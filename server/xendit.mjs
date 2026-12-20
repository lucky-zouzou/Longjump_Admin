import {timingSafeEqual} from 'node:crypto';
import {readFileSync,realpathSync,statSync} from 'node:fs';
import {isAbsolute,resolve,sep} from 'node:path';
import {assertWritable} from '../lib/atomic.mjs';
import {authorize,getLink,listXendit,review,reserve,transition,orderFor,eligible,stale,fail,all,first,XenditError} from '../lib/xendit.mjs';

function readConfig(){
  const path=process.env.LOONGJUMP_XENDIT_FILE;
  if(!path)return null;
  if(!isAbsolute(path))throw Error('private file required');
  const name=realpathSync(path),stat=statSync(name);
  if(!stat.isFile()||stat.size>16384||['public','dist','dist-node'].some(d=>name.startsWith(resolve(d)+sep)))throw Error('invalid file');
  return JSON.parse(readFileSync(name,'utf8'));
}
function configFor(getConfig){
  try{
    const c=getConfig();
    if(c?.enabled!==true)return null;
    const prefix=c.mode==='live'&&c.allowLive===true?'xnd_production_':c.mode==='test'?'xnd_development_':'';
    if(prefix&&typeof c.businessId==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(c.businessId)&&
      typeof c.secretKey==='string'&&c.secretKey.startsWith(prefix)&&/^[!-9;-~]{20,512}$/.test(c.secretKey)&&
      typeof c.callbackToken==='string'&&/^[!-~]{16,512}$/.test(c.callbackToken))return c;
  }catch{/* Credential names, file paths and contents must stay server-side. */}
  fail(503,'请检查 Xendit 商户与环境配置');
}
const validSession=id=>typeof id==='string'&&/^ps-[a-zA-Z0-9_-]{6,96}$/.test(id);
const validPayment=id=>typeof id==='string'&&/^py-[a-zA-Z0-9_-]{6,96}$/.test(id);
const delay=()=>fail(502,'Xendit 状态暂未确认，请查原链接，避免重复创建');
const invalid=()=>fail(409,'Xendit 商户、原单、币种、金额或支付状态不一致，未确认收款');
function tokenMatches(s,token){
  if(!s||s.length>512)return false;
  const a=Buffer.from(s),b=Buffer.from(token);
  return a.length===b.length&&timingSafeEqual(a,b);
}
async function jsonBody(message,limit){
  if(!message.body||Number(message.headers.get('content-length'))>limit)throw Error('body');
  const r=message.body.getReader(),d=new TextDecoder('utf-8',{fatal:true});
  let bytes=0,body='';
  while(true){
    const {done,value}=await r.read();
    if(done)break;
    bytes+=value.byteLength;
    if(bytes>limit){await r.cancel();throw Error('body')}
    body+=d.decode(value,{stream:true});
  }
  return JSON.parse(body+d.decode());
}
async function api(c,fetcher,path,method='GET',body){
  const headers={Authorization:'Basic '+Buffer.from(c.secretKey+':').toString('base64'),Accept:'application/json'};
  if(path.startsWith('/v3/'))headers['api-version']='2024-11-11';
  if(body)headers['Content-Type']='application/json';
  try{
    const result=await fetcher('https://api.xendit.co'+path,{method,headers,body:body?JSON.stringify(body):undefined,
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(result.ok&&!result.redirected)return await jsonBody(result,128*1024);
  }catch{/* Never include provider errors or credentials in client responses. */}
  delay();
}
function checkSession(x,s,id){
  if(!validSession(s?.payment_session_id)||id&&id!==s.payment_session_id||x.session_id&&s.payment_session_id!==x.session_id||
     s.reference_id!==x.id||s.business_id!==x.business_id||s.mode!=='PAYMENT_LINK'||s.session_type!=='PAY'||s.country!=='ID'||
     s.currency!=='IDR'||s.amount!==x.amount||!['ACTIVE','COMPLETED','EXPIRED','CANCELED'].includes(s.status))invalid();
}
function paymentUrl(x,s,now){
  if(s.status!=='ACTIVE'||typeof s.payment_link_url!=='string'||s.payment_link_url.length>2048||
    !(Date.parse(s.expires_at)>now&&Date.parse(s.expires_at)<=Date.parse(x.expires_at)+1000))invalid();
  let u;
  try{u=new URL(s.payment_link_url)}catch{invalid()}
  const hosts=x.environment==='test'?['checkout-staging.xendit.co','dev.xen.to']:['checkout.xendit.co','xen.to'];
  if(u.protocol!=='https:'||u.port||u.username||u.password||!hosts.includes(u.hostname)||
    (u.hostname===hosts[0]?u.pathname!=='/sessions/'+s.payment_session_id:!/^\/[a-zA-Z0-9_-]+$/.test(u.pathname)))invalid();
  return u.href;
}
function paymentFacts(x,s,p,now){
  if(p?.status==='PENDING'||p?.status==='AUTHORIZED')delay();
  if(p?.payment_id!==s.payment_id||p.business_id!==x.business_id||p.country!=='ID'||p.currency!=='IDR'||p.type!=='PAY'||
    p.status!=='SUCCEEDED'||p.request_amount!==x.amount||s.payment_request_id&&p.payment_request_id!==s.payment_request_id||
    !Array.isArray(p.captures)||p.captures.length!==1)invalid();
  const capture=p.captures[0],timestamp=Date.parse(capture?.capture_timestamp);
  if(capture?.capture_amount!==x.amount||!Number.isFinite(timestamp)||timestamp>now+300000||timestamp<Date.parse(x.created_at)-300000)invalid();
  return {paymentId:p.payment_id,paidAt:new Date(timestamp).toISOString()};
}
export function createXendit(db,{getConfig=readConfig,fetcher=fetch,now=Date.now}={}){
  const config=()=>configFor(getConfig);
  const configured=x=>{
    const c=config();
    if(!c)fail(409,'Xendit 尚未启用');
    if(x&&(x.business_id!==c.businessId||x.environment!==c.mode))fail(409,'请核对线上收款商户与环境');
    return c;
  };
  async function share(x,s,actor){
    await authorize(db,actor);
    const o=await orderFor(db,actor,x.order_id);
    if(o.customer_id!==x.customer_id||o.outstanding!==x.amount||eligible(o,now())||
      !await first(db,`SELECT 1 FROM xendit_links WHERE id=? AND revision=? AND status='active'
        AND NOT EXISTS (SELECT 1 FROM xendit_links l WHERE l.order_id=? AND l.environment='live' AND l.status='verified')
        AND NOT EXISTS (SELECT 1 FROM xendit_inbox i JOIN xendit_links l ON l.id=i.link_id
          WHERE l.order_id=? AND l.environment=? AND l.payment_id IS NULL AND i.event='payment_session.completed')`,
      x.id,x.revision,o.id,o.id,x.environment))stale();
    return {status:x.status,url:paymentUrl(x,s,now()),expiresAt:s.expires_at};
  }
  async function sync(x,c,{id=x.session_id,actor=null,event=null,show=false}={}){
    if(!validSession(id))fail(400,'请核对 Xendit 会话编号');
    const s=await api(c,fetcher,'/sessions/'+id);
    checkSession(x,s,id);
    if(event?.event==='payment_session.completed'&&s.status!=='COMPLETED')delay();
    if(event?.event==='payment_session.expired'&&s.status==='ACTIVE')delay();
    let updated=x;
    if(s.status==='COMPLETED'){
      if(!validPayment(s.payment_id))delay();
      const p=await api(c,fetcher,'/v3/payments/'+s.payment_id);
      const facts=paymentFacts(x,s,p,now());
      if(x.payment_id&&x.payment_id!==facts.paymentId)invalid();
      if(!x.payment_id)updated=await transition(db,x,'verified',now(),{actor,sessionId:id,...facts,reason:'已复查支付会话与实际扣款，等待财务核对'});
    }else{
      if(x.payment_id||s.payment_id)invalid();
      const next=s.status.toLowerCase();
      if(x.status==='creating'||x.status==='active'){
        updated=await transition(db,x,next,now(),{actor,sessionId:id,reason:'已查询 Xendit 会话状态'});
      }
    }
    if(show&&updated.status==='active'&&Date.parse(updated.expires_at)>now()){
      return share(updated,s,actor);
    }
    return {status:updated.status};
  }
  async function mutate(a,p){
    await authorize(db,a);
    await assertWritable(db);
    if(!p||typeof p.orderId!=='string'||!p.orderId||p.orderId.length>120)fail(400,'请选择订单');
    const o=await orderFor(db,a,p.orderId);
    if(p.action==='create'){
      const c=configured();
      if(p.mode!==c.mode||p.confirmed!==true)stale();
      const x=await reserve(db,a,o,p,c,now());
      // Persist the unique reference before any network request. An ambiguous timeout
      // leaves this reservation available for reconciliation, never an automatic retry.
      const s=await api(c,fetcher,'/sessions','POST',{reference_id:x.id,session_type:'PAY',mode:'PAYMENT_LINK',
        country:'ID',currency:'IDR',amount:x.amount,allow_save_payment_method:'DISABLED',capture_method:'AUTOMATIC',
        expires_at:x.expires_at,description:'Pembayaran pesanan '+o.order_no});
      checkSession(x,s);
      if(s.status!=='ACTIVE')return sync(x,c,{actor:a,id:s.payment_session_id});
      const saved=await transition(db,x,'active',now(),{actor:a,sessionId:s.payment_session_id,reason:'已生成支付链接'});
      return share(saved,s,a);
    }
    const x=typeof p.id==='string'&&await getLink(db,p.id);
    if(!x||x.order_id!==o.id||x.customer_id!==o.customer_id||x.revision!==p.revision)stale();
    if(['match','unissued','refunded'].includes(p.action))return review(db,a,o,x,p,now());
    const c=configured(x);
    if(p.action==='cancel'){
      if(p.confirmed!==true||x.status!=='active'||!validSession(x.session_id))stale();
      if(await first(db,"SELECT 1 FROM xendit_inbox WHERE link_id=? AND event='payment_session.completed'",x.id))stale();
      await api(c,fetcher,'/sessions/'+x.session_id+'/cancel','POST');
      return sync(x,c,{actor:a});
    }
    if(p.action!=='refresh'||!['creating','active'].includes(x.status))stale();
    return sync(x,c,{id:x.session_id||p.sessionId,actor:a,show:true});
  }
  async function webhook(req){
    const answer=status=>new Response(null,{status,headers:{'Cache-Control':'no-store'}});
    if(req.method!=='POST')return answer(405);
    let c;
    try{c=config()}catch{return answer(503)}
    if(!c)return answer(404);
    if(!tokenMatches(req.headers.get('x-callback-token'),c.callbackToken))return answer(403);
    let event;
    try{event=await jsonBody(req,65536)}catch{return answer(400)}
    if(!['payment_session.completed','payment_session.expired'].includes(event?.event))return answer(204);
    const data=event.data;
    if(event.business_id!==c.businessId||data?.business_id&&data.business_id!==c.businessId)return answer(403);
    if(!validSession(data?.payment_session_id)||typeof data.reference_id!=='string'||data.reference_id.length>64)return answer(400);
    try{
      const x=await getLink(db,data.reference_id);
      if(!x)return answer(204); // Another integration may use the same merchant account.
      if(x.environment!==c.mode||x.business_id!==c.businessId||x.session_id&&x.session_id!==data.payment_session_id||
        data.amount!==x.amount||data.currency!=='IDR'||data.country!=='ID'||data.session_type!=='PAY'||data.mode!=='PAYMENT_LINK')return answer(409);
      if(x.payment_id)return answer(!data.payment_id||data.payment_id===x.payment_id?204:409);
      if(x.status==='expired'&&event.event==='payment_session.expired')return answer(204);
      await assertWritable(db);
      const stamp=new Date(now()).toISOString();
      const queued=await db.prepare(`INSERT INTO xendit_inbox(link_id,event,session_id,received_at,next_attempt)
        VALUES (?,?,?,?,?) ON CONFLICT(link_id,event) DO NOTHING`)
        .bind(x.id,event.event,data.payment_session_id,stamp,stamp).run();
      if(!queued.success)return answer(503);
      if(!queued.meta.changes&&!await first(db,'SELECT 1 FROM xendit_inbox WHERE link_id=? AND event=? AND session_id=?',
        x.id,event.event,data.payment_session_id))return answer(409);
      // No external I/O before the acknowledgement. Only server-side GETs can verify a payment.
      if(running)setImmediate(drain);
      return answer(204);
    }catch(e){return answer(e instanceof XenditError&&e.status===409?409:503)}
  }
  let busy=false,draining=false,running=false,cursor='';
  async function drain(){
    if(draining)return;
    draining=true;
    try{
      const c=config();
      if(!c)return;
      await assertWritable(db);
      const pending=await all(db,`SELECT i.* FROM xendit_inbox i JOIN xendit_links x ON x.id=i.link_id
        WHERE i.next_attempt<=? AND x.business_id=? AND x.environment=?
        ORDER BY i.next_attempt,i.event LIMIT 20`,new Date(now()).toISOString(),c.businessId,c.mode);
      for(const event of pending){
        const x=await getLink(db,event.link_id);
        try{
          if(!x.payment_id)await sync(x,c,{id:event.session_id,event});
          await db.prepare('DELETE FROM xendit_inbox WHERE link_id=? AND event=? AND session_id=?')
            .bind(event.link_id,event.event,event.session_id).run();
        }catch{
          const next=new Date(now()+Math.min(300000,15000*2**Math.min(5,event.attempts))).toISOString();
          await db.prepare('UPDATE xendit_inbox SET attempts=attempts+1,next_attempt=? WHERE link_id=? AND event=? AND attempts=?')
            .bind(next,event.link_id,event.event,event.attempts).run();
          if(event.attempts===5)console.warn('Xendit 回调核验延迟，请按付款参考号核对',event.link_id);
        }
      }
    }catch{console.warn('Xendit 通知核验暂停，请核对配置与系统状态')}
    finally{draining=false}
  }
  async function tick(){
    if(busy)return;
    busy=true;
    try{
      const c=config();
      if(!c)return;
      await assertWritable(db);
      const active=await all(db,`SELECT * FROM xendit_links WHERE status='active' AND business_id=? AND environment=?
        AND NOT EXISTS(SELECT 1 FROM xendit_inbox WHERE link_id=xendit_links.id)
        ORDER BY id<=?,id LIMIT 20`,c.businessId,c.mode,cursor);
      for(const x of active){
        cursor=x.id;
        try{await sync(x,c)}catch{console.warn('Xendit 自动查询未完成，请到在线收款核对')}
      }
    }catch{console.warn('Xendit 查询暂停，请核对配置与系统状态')}
    finally{busy=false}
  }
  function start(){
    if(!process.env.LOONGJUMP_XENDIT_FILE)return {stop(){}};
    running=true;
    const timer=setInterval(tick,300000),first=setTimeout(tick,45000),inbox=setInterval(drain,15000);
    timer.unref();first.unref();inbox.unref();
    return {stop(){running=false;clearInterval(timer);clearTimeout(first);clearInterval(inbox)}};
  }
  async function list(a,filter){
    await authorize(db,a);
    let c;
    try{c=config()}catch{return {...await listXendit(db,a,filter,null,now()),misconfigured:true}}
    return listXendit(db,a,filter,c,now());
  }
  return {list,mutate,webhook,tick,drain,start};
}
