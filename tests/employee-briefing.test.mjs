import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {marketingSamplesFixture} from './marketing-samples-fixture.mjs';
import {workplaceFixture} from './workplace-fixture.mjs';
import {answerWithKnowledge,assistantHome} from '../lib/employee-assistant.mjs';
import {validBriefingContext} from '../lib/employee-briefing.mjs';

function setup(t,base=fixture()){
  t.after(()=>base.sqlite.close());
  return base;
}
const ask=(f,a,question,extra={},now=new Date().toISOString())=>answerWithKnowledge(f.db,a,{question,...extra},{now,apiKey:'test',request:()=>assert.fail('岗位业务不应调用模型')});
const section=(reply,topic)=>reply.briefing.sections.find(s=>s.topic===topic);

test('岗位入口、跨领域提问、追问权限、来源失败和空台账相互独立',async t=>{
  const f=setup(t);
  for(const key of ['admin','indonesia','supply','finance','sales']){
    const a=f.users[key];
    assert.ok(assistantHome(a).briefing.title);
    const r=await ask(f,a,'我的经营简报');
    assert.equal(r.intent,'briefing');
    assert.ok(validBriefingContext(r.briefingContext));
    assert.ok(r.briefing.sections.every(s=>s.total!==null&&s.url.startsWith('/?page=')),JSON.stringify(r));
  }
  const q='哪些店铺销售增长但贡献利润下降，哪些订单可能延期，哪些店铺资金未到账？';
  const publicReply=await ask({db:{prepare(){assert.fail('公开查询不读取简报台账')}}},f.users.admin,q,{mode:'public'});
  assert.equal(publicReply.source,'public-unavailable');
  assert.equal(publicReply.briefing,undefined);
  const admin=await ask(f,f.users.admin,q,{mode:'internal'});
  assert.deepEqual(admin.briefingContext,['margin','delay','collection']);
  const restricted=await ask(f,f.users.sales,'谁负责？',{briefingContext:admin.briefingContext});
  assert.equal(restricted.briefing,undefined);
  assert.match(restricted.answer,/权限/);
  assert.equal(validBriefingContext(['margin','margin']),false);
  assert.equal(validBriefingContext(['自定义SQL']),false);
  assert.equal(validBriefingContext([{role:'管理员'}]),false);
  const broken={db:{prepare(sql){if(sql.includes('FROM series_production_orders o LEFT JOIN users'))throw Error('secret');return f.db.prepare(sql);},batch:f.db.batch}};
  const some=await ask(broken,f.users.admin,'哪些订单可能延期，哪些店铺资金未到账？');
  assert.equal(section(some,'delay').total,null);
  assert.equal(section(some,'collection').total,0);
  assert.doesNotMatch(JSON.stringify(some),/secret/);
});

test('老板只比较已核定同店，贡献利润按各项成本重算，不把资料不全当零',async t=>{
  const f=setup(t);
  for(const [month,to,revenue,ads] of [['2026-09','2026-09-30',100000,8000],['2026-10','2026-10-31',110000,23000]]){
    const actual={revenue,product:10000,platform:0,ads,sample:0,postage:0,warehouse:0,other:0};
    const row={id:'shop1',name:'印尼店',site:'印尼',channel:'TikTok',owners:['运营甲'],closingBasis:{ready:true},expectedDays:30,missingDates:[],actual,estimate:actual};
    const report={month,to,rows:[row,{...row,id:'other',name:'未核定店铺',actual:{...actual,product:null}}]};
    f.sqlite.prepare("INSERT INTO finance_period_events VALUES(?,?,1,'closed',?,'TEST','admin-1',?)").run(month,month,JSON.stringify({operatingFinance:report}),to);
  }
  const r=await ask(f,f.users.admin,'哪些店铺销售增长但贡献利润下降？',{},'2026-11-15T00:00:00Z');
  const s=section(r,'margin');
  assert.equal(s.total,1,JSON.stringify(s));
  assert.match(s.items[0].reason,/贡献利润下降 ¥50/);
  assert.equal(s.items[0].owner,'运营甲');
  assert.match(s.items[0].url,/month=2026-10&to=2026-10-31&shopId=shop1/);
  assert.doesNotMatch(JSON.stringify(r),/未核定店铺/);
});

test('供应链临近交期和逾期，已完工订单排除，调整后追问实时重读',async t=>{
  const f=setup(t);
  for(const [id,status,due] of [['a','in_production','2026-11-08'],['b','in_production','2026-11-13'],['c','completed','2026-11-09'],['d','pending','2026-11-14']]){
    f.sqlite.prepare(`INSERT INTO series_production_orders
      (id,purchase_order_id,month,series_name,factory_name,status,total_planned_qty,creator_id,created_at,updated_at,promised_completion_date)
      VALUES(?,?,'2026-11',?,'工厂甲',?,60,'admin-1','2026-11-01','2026-11-02',?)`).run(id,'p'+id,id,status,due);
  }
  const at='2026-11-10T02:00:00Z';
  const r=await ask(f,f.users.supply,'哪些订单可能延期？',{},at);
  assert.equal(section(r,'delay').total,2);
  assert.match(section(r,'delay').items[0].status,/逾期 2 天/);
  f.sqlite.exec("UPDATE series_production_orders SET status='completed' WHERE id='a'");
  const follow=await ask(f,f.users.supply,'下一步怎么办？',{briefingContext:r.briefingContext},at);
  assert.equal(section(follow,'delay').total,1);
  assert.match(section(follow,'delay').items[0].url,/production-tracking/);
});

test('财务简报区分在途及取消单，范围切换即时生效，不把历史上下文当授权',async t=>{
  const f=setup(t);
  for(const kind of ['bank','ads','ksher']){
    f.sqlite.prepare("INSERT INTO finance_feed_entries VALUES(?,?,'PRIVATE','TEST',1,'2026-11-20','{}','sync',NULL,'2026-11-20')").run(kind,kind);
  }
  for(const status of ['open','cancelled']){
    f.sqlite.prepare(`INSERT INTO execution_records(id,kind,reference,actor_id,site,channel,currency,business_date,status,data_json,created_at,updated_at)
      VALUES(?, 'withdrawal',?,'admin-1','印尼','TikTok','IDR','2026-11-01',?,?,'2026-11-01','2026-11-01')`)
      .run(status,'TEST-'+status,status,JSON.stringify({shopId:'A',shopName:'印尼店',amountMinor:123400}));
  }
  const r=await ask(f,f.users.finance,'哪些店铺资金未到账，哪些费用缺少依据，自动对账呢？');
  assert.equal(section(r,'collection').total,1);
  assert.match(section(r,'collection').items[0].reason,/1,234 IDR/);
  assert.doesNotMatch(JSON.stringify(r),/TEST-cancelled/);
  assert.match(section(r,'feeds').url,/financeTab=feeds/);
  assert.deepEqual(section(r,'feeds').items.map(r=>r.url),['bank','ksher','ads'].map(feed=>'/?page=finance-workbench&financeTab=feeds&feed='+feed));
  assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
  f.sqlite.exec("INSERT INTO finance_feed_decisions VALUES('ads',1,'ignored','','','TEST','finance-1','2026-11-21')");
  assert.equal(section(await ask(f,f.users.finance,'自动对账待核'),'feeds').total,2);
  f.sqlite.prepare("INSERT INTO finance_access_modes(user_id,mode,actor_id,reason,updated_at) VALUES(?,'scoped',?,'TEST','2026-11-01')").run(f.users.finance.id,f.users.admin.id);
  const limited=await ask(f,f.users.finance,'刷新一下',{briefingContext:r.briefingContext});
  assert.deepEqual(limited.briefingContext,['expense']);
  assert.doesNotMatch(JSON.stringify(limited),/TEST-open|印尼店|financeTab=feeds/);
});

test('获授权的费用缺凭证可跨页检查，补齐后追问不再提示',async t=>{
  const f=setup(t,await workplaceFixture());
  const id=await f.expense();
  await f.approve(id);
  for(let i=0;i<51;i++){
    f.sqlite.prepare(`INSERT INTO workplace_requests(id,operation_id,kind,user_id,unit_id,business_date,status,data_json,created_at,updated_at)
      SELECT ?,?,kind,user_id,unit_id,business_date,'submitted',data_json,'2099-01-01',updated_at FROM workplace_requests WHERE id=?`)
      .run('draft'+i,'draft-op'+i,id);
  }
  const r=await ask(f,f.users.finance,'哪些费用缺少依据');
  assert.equal(section(r,'expense').total,1,JSON.stringify(r));
  assert.equal(section(r,'expense').items[0].url,'/?page=finance-workbench&view=expenses&entity='+id);
  await f.proof(id);
  assert.equal(section(await ask(f,f.users.finance,'刷新一下',{briefingContext:r.briefingContext}),'expense').total,0);
});

test('运营只读取当前站点和平台的已报广告费，跨国提问要求先切换工作区',async t=>{
  const f=setup(t);
  const date=new Date(Date.now()-2*86400000).toISOString().slice(0,10);
  for(const [site,sku,amount] of [['印尼','BAG-A',300],['马来西亚','BAG-B',900]]){
    f.sqlite.prepare("INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind) VALUES(?,?,?,?,'TikTok',1,1,'admin-1',?,'complete')").run(site,site,date,site,date);
    f.sqlite.prepare("INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,currency,reported_amount,ad_cost,actor_id,created_at) VALUES(?,?,?,?,'TikTok',?,1,'CNY',100,?,'admin-1',?)").run(site,site,date,site,sku,amount,date);
  }
  const r=await ask(f,f.users.indonesia,'哪些商品广告消耗异常，哪些款需要补货？');
  assert.deepEqual(r.briefingContext,['spend','stock']);
  assert.match(section(r,'spend').items[0].title,/BAG-A/);
  assert.doesNotMatch(JSON.stringify(section(r,'spend')),/BAG-B|900/);
  const other=await ask(f,f.users.indonesia,'马来西亚广告消耗异常？');
  assert.match(other.answer,/切换到/);
  assert.equal(other.briefing,undefined);
});

test('销售按当前归属跟进，仓库查出库，匹配后无须重复处理，同岗不同人隔离',async t=>{
  const f=setup(t);
  const order=await f.create({});
  await f.approve(order);
  await f.ship(order,1);
  f.sqlite.prepare("UPDATE wholesale_orders SET due_date='2026-01-01' WHERE id=?").run(order);
  const sale=await ask(f,f.users.sales,'哪些客户应该跟进，哪些客户可能复购？');
  assert.equal(section(sale,'follow').total,1);
  assert.match(section(sale,'follow').items[0].reason,/100,000 IDR/);
  assert.equal(section(sale,'repeat').total,0);
  assert.equal(section(await ask(f,f.users.sales2,'客户跟进'),'follow').total,0);
  const stock=await ask(f,f.users.supply,'哪些出库单未关联，哪些退货重复登记？');
  assert.equal(section(stock,'outbound').total,1);
  assert.equal(section(stock,'returns').total,0);
  assert.equal(section(await ask(f,f.users.supply2,'仓库简报'),'outbound').total,0);
  f.sqlite.exec("INSERT INTO qianyi_outbound_matches SELECT 'wholesale:'||id,'local','source','[]','[]','matched','2026-11-01','run' FROM wholesale_shipments");
  const fresh=await ask(f,f.users.supply,'刷新一下',{briefingContext:stock.briefingContext});
  assert.equal(section(fresh,'outbound').total,0);
});

test('达人商务只查可见合作，寄样以实际出库为准，复合作需已完成且存在通过验收的内容',async t=>{
  const f=setup(t,marketingSamplesFixture());
  const {id}=await f.create();await f.approve(id);await f.assign(id);
  const q='哪些达人寄样后未交付，哪些达人值得再次合作？';
  assert.equal(section(await ask(f,f.users.bd,q),'delivery').total,0);
  await f.ship(id);
  const r=await ask(f,f.users.bd,q);
  assert.equal(section(r,'delivery').total,1);
  assert.equal(section(r,'partner').total,0);
  assert.doesNotMatch(JSON.stringify(await ask(f,f.users.other,q)),/测试达人|sample-round/);
  f.sqlite.exec(`UPDATE creator_rounds SET status='completed',completed_at=updated_at;
    INSERT INTO creator_contents(id,round_id,kind,url,published_at,status,data_json,created_at,updated_at)
    VALUES('c','sample-round','video','https://example.test/video','2026-11-01','accepted','{}','2026-11-01','2026-11-01')`);
  const done=await ask(f,f.users.bd,q);
  assert.equal(section(done,'partner').total,1);
  assert.equal(section(done,'delivery').total,0);
});

test('同客多次净成交可回访，全退后剔除，历史重复凭证单独提示且保持原记录',async t=>{
  const f=setup(t);
  const first=await f.create({qty:2}),second=await f.create({qty:2});
  f.sqlite.prepare('UPDATE wholesale_orders SET customer_id=(SELECT customer_id FROM wholesale_orders WHERE id=?) WHERE id=?').run(first,second);
  for(const id of [first,second]){
    await f.approve(id);
    await f.ship(id,2);
    f.sqlite.prepare(`INSERT INTO wholesale_finance_entries(id,order_id,kind,amount,reference,business_date,note,actor_id,created_at)
      SELECT ?,order_id,'receipt',200000,?,business_date,'TEST','finance-1',business_date FROM wholesale_shipments WHERE order_id=?`).run(id,id,id);
  }
  assert.equal(section(await ask(f,f.users.sales,'哪些客户可能复购？'),'repeat').total,1);
  for(const [i,proof] of ['TEST-01','ＴＥＳＴ-01'].entries()){
    f.sqlite.prepare(`INSERT INTO wholesale_returns(id,order_id,order_item_id,qty,amount,resellable,allocations_json,business_date,proof_ref,reason,actor_id,created_at)
      SELECT ?,i.order_id,i.id,1,100000,0,'[]',s.business_date,?,'TEST','supply-1',s.business_date
      FROM wholesale_order_items i JOIN wholesale_shipments s ON s.order_id=i.order_id WHERE i.order_id=?`).run('return-'+i,proof,first);
  }
  const before=f.sqlite.prepare('SELECT total_changes() n').get().n;
  assert.equal(section(await ask(f,f.users.sales,'哪些客户可能复购？'),'repeat').total,0);
  const r=await ask(f,f.users.supply,'哪些退货重复登记？');
  assert.equal(section(r,'returns').total,1);
  assert.match(section(r,'returns').items[0].reason,/涉及 2 行/);
  const owner=await ask(f,f.users.supply,'谁负责？',{briefingContext:r.briefingContext});
  assert.match(owner.answer,/供应链甲/);
  assert.equal(f.sqlite.prepare('SELECT total_changes() n').get().n,before);
});
