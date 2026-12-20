import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {indonesiaDate} from '../lib/wholesale.mjs';
import {expireWholesaleReservations} from '../lib/wholesale-workflow.mjs';
import {createXendit} from '../server/xendit.mjs';

async function setup(t,{mode='live',approve=true,confirm=true}={}){
  const f=fixture({workflowVersion:2}),{users,sqlite}=f;
  t.after(()=>sqlite.close());
  const id=await f.create({saleType:'cash',businessDate:indonesiaDate()});
  let at=Date.now();
  const expiry=new Date(at+3600000).toISOString();
  if(approve)await f.change(users.supply,id,'orderApprove',{supplyUserId:users.supply.id,
    logisticsUserId:users.supply.id,reservationExpiresAt:expiry,stockBasisConfirmed:true,reason:'测试库存价格审核'});
  if(approve&&confirm)await f.change(users.sales,id,'orderCustomerConfirm',{proofRef:'TEST 客户确认订单'});
  const config={enabled:true,mode,allowLive:true,businessId:'company_01',callbackToken:'TEST_ONLY_CALLBACK_001',
    secretKey:'xnd_'+(mode==='live'?'production':'development')+'_ONLY_FOR_TESTS_01'};
  const requests=[],sessions=[],payment={};
  let error=false;
  const fetcher=async(url,init)=>{
    const u=new URL(url);
    requests.push({url,init});
    assert.equal(u.origin,'https://api.xendit.co');
    assert.equal(init.headers.Authorization,'Basic '+Buffer.from(config.secretKey+':').toString('base64'));
    assert.equal(init.redirect,'error');
    if(u.pathname==='/sessions'){
      const body=JSON.parse(init.body),sid='ps-session_000'+sessions.length;
      const session={...body,business_id:config.businessId,status:'ACTIVE',payment_session_id:sid,
        payment_link_url:'https://'+(mode==='test'?'checkout-staging.':'checkout.')+'xendit.co/sessions/'+sid};
      sessions.push(session);
      if(error)throw Error(config.secretKey);
      return Response.json(session);
    }
    const s=sessions.find(x=>u.pathname==='/sessions/'+x.payment_session_id||u.pathname==='/sessions/'+x.payment_session_id+'/cancel');
    if(s){
      if(u.pathname.endsWith('/cancel')){assert.equal(init.method,'POST');s.status='CANCELED'}
      return Response.json(s);
    }
    if(u.pathname==='/v3/payments/'+payment.payment_id){
      assert.equal(init.headers['api-version'],'2024-11-11');
      return Response.json(payment);
    }
    throw Error('Unexpected request');
  };
  const provider=createXendit(f.db,{getConfig:()=>config,fetcher,now:()=>at});
  const create=(a=users.sales,extra={})=>provider.mutate(a,{orderId:id,version:f.orderRow(id).version,
    action:'create',amount:500000,mode,confirmed:true,...extra});
  const latest=()=>sqlite.prepare('SELECT * FROM xendit_links ORDER BY rowid DESC LIMIT 1').get();
  const mutate=(a,action,extra={})=>provider.mutate(a,{orderId:id,id:latest().id,revision:latest().revision,confirmed:true,action,...extra});
  const count=table=>sqlite.prepare('SELECT COUNT(*) n FROM '+table).get().n;
  const pay=()=>{
    const s=sessions.at(-1);
    Object.assign(s,{status:'COMPLETED',payment_id:'py-paid_1234567',payment_request_id:'pr-request_0001'});
    Object.assign(payment,{business_id:s.business_id,country:'ID',type:'PAY',currency:'IDR',payment_id:s.payment_id,
      payment_request_id:s.payment_request_id,status:'SUCCEEDED',request_amount:s.amount,
      captures:[{capture_timestamp:new Date(at).toISOString(),capture_amount:s.amount}]});
  };
  const callback=async(data={},token=config.callbackToken,event='payment_session.completed')=>{
    const result=await provider.webhook(new Request('https://localhost/api/integrations/xendit',{method:'POST',
      headers:{'x-callback-token':token},body:JSON.stringify({event,business_id:config.businessId,data:{...sessions.at(-1),...data}})}));
    return result.status;
  };
  const receipt=(amount=500000)=>f.change(users.finance,id,'financeAdd',{kind:'receipt',amount,reference:crypto.randomUUID(),
    businessDate:indonesiaDate(),note:'银行实际到账核对依据 TEST'});
  return {...f,id,config,requests,sessions,payment,provider,create,latest,mutate,count,pay,callback,receipt,
    turnOff:()=>{config.enabled=false},advance:ms=>{at+=ms},timeout:()=>{error=true},expiry};
}

test('在线收款默认关闭，配置、权限、本人客户、审批与客户确认逐层生效',async t=>{
  const f=await setup(t),{users:u,provider:s}=f;
  const off=createXendit(f.db,{getConfig:()=>null,fetcher:()=>assert.fail()});
  assert.equal((await off.list(u.sales,{})).enabled,false);
  await assert.rejects(off.mutate(u.sales,{action:'create',orderId:f.id}),{status:409});
  for(const a of [u.supply,u.malaysia,{...u.sales,site:'马来西亚'},{...u.finance,financeMode:'scoped'}]){
    await assert.rejects(s.list(a,{}),{status:403});await assert.rejects(f.create(a),{status:403});
  }
  assert.equal((await s.list(u.sales2,{})).total,0);
  assert.equal((await s.list(u.sales,{orderId:'not-an-order'})).total,0);
  assert.equal((await s.list(u.sales,{orderId:f.id})).total,1);
  await assert.rejects(f.create(u.sales2),{status:403});
  f.config.allowLive=false;
  assert.equal((await s.list(u.sales,{})).misconfigured,true);
  await assert.rejects(f.create(),{status:503});f.config.allowLive=true;
  await assert.rejects(f.create(u.sales,{confirmed:false}),{status:409});
  await assert.rejects(f.create(u.sales,{amount:500001}),{status:409});
  assert.equal(f.requests.length,0);
  const pending=await setup(t,{approve:false});
  assert.equal((await pending.provider.list(u.sales,{})).total,0);
  await assert.rejects(pending.create(),{status:409});
  const wait=await setup(t,{confirm:false});
  assert.equal((await wait.provider.list(u.sales,{})).rows[0].blocked,'confirmation');
  await assert.rejects(wait.create(),{status:409});
});

test('生成只请求一次，订单余额、商户与链接域名重新验证，密钥及客户资料不回传',async t=>{
  const f=await setup(t),{users:u,provider:s}=f;
  const out=await Promise.allSettled([f.create(),f.create()]);
  assert.equal(out.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(f.requests.length,1);
  assert.equal(f.latest().status,'active');
  assert.equal(f.count('xendit_events'),2);
  const data=JSON.parse(f.requests[0].init.body);
  assert.equal(data.amount,500000);
  assert.equal(data.allow_save_payment_method,'DISABLED');
  assert.equal(data.session_type,'PAY');assert.equal(data.mode,'PAYMENT_LINK');
  assert.ok(!f.requests[0].init.body.includes('081200000'));
  const current=await s.list(u.sales,{view:'current',orderId:f.id});
  assert.equal(current.current,1);
  assert.equal((await s.list(u.sales,{view:'current',orderId:'not-an-order'})).current,0);
  assert.equal((await s.list(u.sales,{view:'orders'})).total,0);
  assert.equal((await s.list(u.sales2,{view:'history'})).total,0);
  assert.ok(!JSON.stringify(current).includes(f.config.callbackToken)&&!JSON.stringify(current).includes(f.config.secretKey));
  assert.ok(!JSON.stringify(current).includes('https://'));
  await assert.rejects(f.create(),{status:409});
  const session=f.sessions[0],valid=session.payment_link_url;
  session.payment_link_url='https://checkout.xendit.co.example.org/sessions/'+session.payment_session_id;
  await assert.rejects(f.mutate(u.sales,'refresh'),{status:409});
  session.payment_link_url=valid;
  assert.equal((await f.mutate(u.sales,'refresh')).url,valid);
  await f.receipt(100000);
  await assert.rejects(f.mutate(u.sales,'refresh'),{status:409});
  assert.equal((await f.mutate(u.sales,'cancel')).status,'canceled');
  await assert.rejects(f.create(),{status:409});
  await f.create(u.sales,{amount:400000});
  assert.equal(f.count('xendit_links'),2);
});

test('回调校验令牌及关联，复查支付会话、实际扣款。重复通知不自动记账或放货',async t=>{
  const f=await setup(t),{users:u}=f;
  await f.create();
  assert.equal(await f.callback({},'bad'),403);
  assert.equal(await f.callback({business_id:'wrong'}),403);
  assert.equal(await f.callback({payment_session_id:'ps-another123'}),409);
  assert.equal(await f.callback({currency:'PHP'}),409);
  assert.equal(await f.callback({amount:450000}),409);
  assert.equal(f.requests.length,1);
  assert.equal(await f.callback(),204);
  assert.equal(f.requests.length,1);
  await f.provider.drain();
  assert.equal(f.latest().status,'active');
  f.pay();
  for(const invalid of [{business_id:'other'},{country:'SG'},{status:'FAILED'},{payment_request_id:'pr-other'},
    {request_amount:400000},{currency:'PHP'},{captures:[]},{captures:[{capture_amount:100,capture_timestamp:new Date().toISOString()}]}]){
    const before={...f.payment};
    Object.assign(f.payment,invalid);
    assert.equal(await f.callback(),204);
    f.advance(300000);
    const requests=f.requests.length;
    await f.provider.drain();
    assert.equal(f.requests.length,requests+2);
    assert.equal(f.latest().status,'active');
    Object.assign(f.payment,before);
  }
  assert.equal(await f.callback(),204);
  f.advance(300000);
  await f.provider.drain();
  assert.equal(f.latest().status,'verified');
  const calls=f.requests.length;
  assert.equal(await f.callback(),204);
  assert.equal(await f.callback({},undefined,'payment_session.expired'),204);
  assert.equal(f.requests.length,calls);
  assert.equal(f.count('xendit_events'),3);
  assert.equal(f.count('wholesale_finance_entries'),0);
  assert.equal(f.count('wholesale_bank_receipts'),0);
  assert.equal(f.count('wholesale_release_instructions'),0);
  await assert.rejects(f.create(),{status:409});
  await assert.rejects(f.mutate(u.sales,'refunded',{reason:'未授权的退款确认'}),{status:403});
});

test('独立财务只关联本单未冲正实收，撤销核销后重开复核，未产生第二笔收款',async t=>{
  const f=await setup(t),{users:u,provider:s}=f;
  await f.create();f.pay();await s.tick();
  assert.equal(f.latest().status,'verified');
  const options={reason:'已复核平台编号及到账',entryId:'unknown'};
  await assert.rejects(f.mutate(u.finance,'match',options),{status:409});
  await f.receipt();
  const x=await s.list(u.finance,{view:'current'});
  assert.equal(x.rows[0].link.receipts.length,1);
  options.entryId=x.rows[0].link.receipts[0].id;
  await f.mutate(u.finance,'match',options);
  assert.equal(f.latest().status,'matched');
  assert.equal(f.count('wholesale_finance_entries'),1);
  assert.equal(f.count('wholesale_release_instructions'),1);
  assert.equal((await s.list(u.finance,{view:'current'})).total,0);
  await assert.rejects(f.mutate(u.finance,'match',options),{status:409});
  await f.change(u.finance,f.id,'financeReverse',{entryId:options.entryId,reference:'TEST-VOID',businessDate:indonesiaDate(),note:'核销有误测试撤销'});
  assert.equal(f.latest().status,'verified');
  assert.equal((await s.list(u.finance,{view:'current'})).rows[0].link.receipts.length,0);
  assert.equal(await f.callback(),204);
});

test('超时保留请求原号，支持找回及会话到期后确认未生成；平台撤销或已过期后解除锁库阻塞',async t=>{
  const f=await setup(t),{users:u}=f;
  f.timeout();
  await assert.rejects(f.create(),e=>e.status===502&&!String(e).includes(f.config.secretKey));
  assert.equal(f.latest().status,'creating');
  await assert.rejects(f.create(),{status:409});
  assert.equal(f.requests.length,1);
  await assert.rejects(f.mutate(u.finance,'unissued',{reason:'测试查询未生成会话'}),{status:409});
  const info=await f.mutate(u.sales,'refresh',{sessionId:f.sessions[0].payment_session_id});
  assert.equal(info.status,'active');
  await assert.rejects(f.change(u.admin,f.id,'orderCancel',{reason:'不能取消有效链接订单'}));
  await expireWholesaleReservations(f.db,{now:f.expiry});
  assert.equal(f.orderRow(f.id).status,'approved');
  f.sessions[0].status='EXPIRED';
  await f.provider.tick();
  assert.equal(f.latest().status,'expired');
  await expireWholesaleReservations(f.db,{now:f.expiry});
  assert.notEqual(f.orderRow(f.id).status,'approved');
  const lost=await setup(t);
  lost.timeout();await assert.rejects(lost.create(),{status:502});
  lost.advance(36*60000);
  await lost.mutate(u.finance,'unissued',{reason:'已查询商户后台无记录'});
  assert.equal(lost.latest().status,'unissued');
  lost.pay();
  assert.equal(await lost.callback(),204);
  await lost.provider.drain();
  assert.equal(lost.latest().status,'verified');
});

test('测试环境链接不占用正式订单和库存，不得充当银行实收',async t=>{
  const f=await setup(t,{mode:'test'});
  await f.create();
  assert.equal(f.count('xendit_order_holds'),0);
  f.pay();
  await f.provider.tick();
  assert.equal(f.latest().status,'verified');
  assert.equal(f.count('xendit_order_holds'),0);
  assert.equal(f.count('wholesale_finance_entries'),0);
  await assert.rejects(f.mutate(f.users.finance,'match',{entryId:'OTHER',reason:'不允许测试录入'}),{status:403});
  assert.throws(()=>f.sqlite.exec('DELETE FROM xendit_events'),/immutable/);
});


test('迟到和重复通知在外部回查前应答，重启恢复，支付接口延迟时保持核验中',async t=>{
  const f=await setup(t);
  await f.create();
  f.sessions[0].status='EXPIRED';
  await f.provider.tick();
  assert.equal(f.count('xendit_order_holds'),0);
  f.advance(86400000);
  f.pay();
  f.payment.status='PENDING';
  const before=f.requests.length;
  const acknowledged=await Promise.all([f.callback(),f.callback(),f.callback()]);
  assert.deepEqual(acknowledged,[204,204,204]);
  assert.equal(f.requests.length,before);
  assert.equal(f.count('xendit_inbox'),1);
  assert.equal(f.count('xendit_order_holds'),1);
  const rows=await f.provider.list(f.users.sales,{view:'current'});
  assert.equal(rows.rows[0].link.verifying,true);
  assert.equal((await f.provider.list(f.users.sales,{view:'orders'})).total,0);
  const restarted=createXendit(f.db,{getConfig:()=>f.config,now:()=>Date.now()+2*86400000,
    fetcher:async()=>{throw Error('offline')}});
  await restarted.drain();
  assert.equal(f.count('xendit_inbox'),1);
  f.advance(2*86400000);
  await f.provider.drain();
  assert.equal(f.count('xendit_inbox'),1);
  assert.equal(f.latest().status,'expired');
  f.payment.status='SUCCEEDED';
  f.advance(300000);
  await Promise.all([f.provider.drain(),f.provider.drain()]);
  assert.equal(f.latest().status,'verified');
  assert.equal(f.count('xendit_inbox'),0);
  assert.equal(f.count('wholesale_finance_entries'),0);
  assert.equal(f.count('wholesale_release_instructions'),0);
});

test('测试超时记录不妨碍切换正式环境，不自动认定已付款',async t=>{
  const f=await setup(t,{mode:'test'});
  f.timeout();
  await assert.rejects(f.create(),{status:502});
  f.config.mode='live';f.config.secretKey='xnd_production_ONLY_FOR_TESTS_01';
  assert.equal((await f.provider.list(f.users.sales,{})).total,1);
  assert.equal((await f.provider.list(f.users.sales,{view:'current'})).current,0);
  assert.equal(f.count('xendit_order_holds'),0);
  f.advance(36*60000);
  await f.mutate(f.users.finance,'unissued',{reason:'已核对测试环境无会话'});
  assert.equal(f.latest().status,'unissued');
});
