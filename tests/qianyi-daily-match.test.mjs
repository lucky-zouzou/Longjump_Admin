import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {qianyiDayGroups,qianyiShops} from '../lib/qianyi-model.mjs';
import {qianyiSkuMatcher} from '../lib/qianyi-matching.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {matchDaily} from '../server/qianyi-daily-match.mjs';

const day='2026-12-02',now=()=>new Date('2026-12-03T08:00:00Z');
const shops=[1,2].map(shopId=>({shopId,name:'TEST '+shopId,siteCode:'MY',platform:'TIKTOK',currency:'MYR',status:'UNLOCK',authExpiredStatus:'NORMAL'}));
const order=(id,payAmount,sku='BAG-A')=>({orderNumber:'ORDER-'+id,shopId:id,shop:shops[id-1].name,siteCode:'MY',platform:'TIKTOK',
 currency:'MYR',shippingTime:Date.parse(day+'T08:00:00+08:00'),status:'SHIPPED',tag:{},skuList:[{orderSkuId:id,sku,quantity:2,payAmount,tag:{}}]});
const group=orders=>qianyiDayGroups(orders,qianyiShops(shops),day)[0];

async function setup(t,orders=[order(1,30),order(2,50)]){
 const {sqlite:db,users:{admin}}=fixture();t.after(()=>db.close());
 const client={orders:async()=>orders,list:async type=>type==='QUERY_SHOP_LIST'?shops:[]};
 const svc=createQianyiSync({db,client,credentials:()=>null,now});
 svc.configure(admin,{version:svc.settings().version,syncEnabled:true,importEnabled:true,startDate:day,confirmed:true});
 await svc.sync(admin,{date:day});
 const batch={...db.prepare('SELECT * FROM qianyi_sales_batches').get(),status:'review'};
 const match=qianyiSkuMatcher(db.prepare('SELECT sku FROM sku_settings').all());
 const check=(g=group(orders),extra={})=>matchDaily({db,g,batch,match,...extra});
 return {db,admin,batch,check};
}

function manual(t,rows=[]){
 const {sqlite:db,users:{admin}}=fixture();t.after(()=>db.close());
 for(const s of qianyiShops(shops))db.prepare('INSERT INTO qianyi_shops VALUES(?,?,?,?,?,?,?,?)').run(s.id,s.name,s.site,s.channel,s.currency,s.active,s.auth_status,day);
 const batch={business_date:day,site:'马来西亚',channel:'TikTok',status:'review',import_id:null};
 db.prepare(`INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind)
  VALUES('manual','manual',?,'马来西亚','TikTok',?,?,?,?,?)`).run(day,rows.length,rows.reduce((a,r)=>a+r.qty,0),admin.id,day,rows.length?'complete':'zero');
 for(const r of rows)db.prepare(`INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,unit_price,amount,reported_amount,currency,actor_id,created_at)
  VALUES(?,'manual',?,'马来西亚','TikTok',?,?,?,?,?,?,?,?)`).run(r.id,day,r.sku,r.qty,r.amount/r.qty,r.amount,r.amount,r.currency||'MYR',admin.id,day);
 const match=qianyiSkuMatcher(db.prepare('SELECT sku FROM sku_settings').all());
 return {db,check:(g,extra={})=>matchDaily({db,g,batch,match,...extra})};
}

test('first manual link uses canonical SKU, four-decimal amounts and independent line order, without writing',t=>{
 const {db,check}=manual(t,[{id:'a',sku:'BAG-A',qty:4,amount:30.1234},{id:'b',sku:'BAG-B',qty:2,amount:50}]);
 const first=order(1,50,'BAG-B');
 first.skuList.push({orderSkuId:3,sku:'bag-a',quantity:2,payAmount:30.0234});
 const g=group([first,order(2,0.1)]),snapshot=structuredClone(g);
 db.exec('PRAGMA query_only=ON');
 const result=check(g);
 assert.equal(result.ok,true,result.reason);assert.equal(result.report.id,'manual');
 assert.deepEqual(result.targets,['b','a','a']);assert.deepEqual(g,snapshot);
 assert.equal(check(g,{match:qianyiSkuMatcher([{sku:'BAG-A'},{sku:'Bag-A'},{sku:'BAG-B'}])}).ok,false);
});

test('explicit zero and complete are distinct, missing or partial is never zero',async t=>{
 const {db,check}=manual(t);
 assert.deepEqual(check(group([])).targets,[]);
 db.exec("UPDATE qianyi_shops SET auth_status='EXPIRED' WHERE id='2'");
 assert.equal(check(group([])).ok,false);
 db.exec("UPDATE qianyi_shops SET auth_status='NORMAL'");
 assert.equal(check(group([order(1,0)])).ok,false);
 for(const kind of ['complete','partial','cost']){
  db.prepare('UPDATE sales_imports SET report_kind=?').run(kind);
  assert.equal(check(group([])).ok,false);
 }
 const automatic=await setup(t,[]);
 assert.equal(automatic.check().ok,true);
});

test('a foreign zero placeholder is not a confirmed shop amount',t=>{
 const {check}=manual(t,[{id:'a',sku:'BAG-A',qty:2,amount:0,currency:'USD'}]);
 assert.equal(check(group([{...order(1,0),currency:'USD'}])).ok,false);
});

test('reject duplicate, partial, reversed, incomplete money, currency mismatch and sub-cent changes',t=>{
 const {db,check}=manual(t,[{id:'a',sku:'BAG-A',qty:2,amount:30.1234}]);
 const original=group([order(1,30.1234)]);
 assert.equal(check(original).ok,true);
 for(const val of [null,30.1235,30.12341,-30.1234,NaN])assert.equal(check(group([order(1,val)])).ok,false);
 for(const alter of [g=>g.lines.push(g.lines[0]),g=>g.rows.push(g.rows[0]),g=>g.rows[0].qty++,g=>g.lines[0].qty++,g=>g.issues.push('授权异常'),
  g=>g.lines[0].lineId='',g=>g.lines[0].shopId='3',g=>g.lines[0].currency='USD',g=>g.rows[0].amount=0]){
  const g=structuredClone(original);alter(g);assert.equal(check(g).ok,false);
 }
 for(const sql of [
  "UPDATE sales_imports SET report_kind='partial'",
  "UPDATE sales_imports SET reversed_at='2026-12-03'",
  "UPDATE sales_imports SET import_key='QIANYI:OLD'",
  "UPDATE sales_records SET reversed_at='2026-12-03'",
  'UPDATE sales_records SET reported_amount=NULL',
  'UPDATE sales_records SET reported_amount=30.1235,amount=30.1235',
  "INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind) SELECT 'other','other',business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind FROM sales_imports",
  "INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,amount,reported_amount,currency,actor_id,created_at) SELECT 'other',import_id,business_date,site,channel,sku,qty,amount,reported_amount,currency,actor_id,created_at FROM sales_records"
 ]){
  db.exec('SAVEPOINT changed');db.exec(sql);assert.equal(check(original).ok,false,sql);db.exec('ROLLBACK TO changed; RELEASE changed');
 }
});

test('prior acceptance requires identical immutable order lines even when report totals match',async t=>{
 const {check,batch,db}=await setup(t);
 const id=db.prepare('SELECT id FROM sales_records').get().id;
 assert.deepEqual(check().targets,[id,id]);
 assert.equal(check(group([order(1,50),order(2,30)])).ok,false);
 assert.equal(check(group([order(1,30.0001),order(2,49.9999)])).ok,false);
 const newId=order(2,50);newId.orderNumber='REPLACED';
 assert.equal(check(group([order(1,30),newId])).ok,false);
 const changed=group([order(1,30),order(2,50)]);
 changed.lines[0].qty++;changed.lines[1].qty--;
 assert.equal(check(changed).ok,false);
 assert.equal(check(undefined,{batch:{...batch,fingerprint:'stale'}}).ok,false);
 db.exec(`INSERT INTO erp_sales_acceptances SELECT 'other',business_date,site,channel,revision+1,fingerprint,import_id,
  '["missing","other"]',actor_id,evidence,created_at FROM erp_sales_acceptances`);
 assert.equal(check().ok,false);
});

test('a source already linked to another live date cannot be reassigned',async t=>{
 const {check,db}=await setup(t);
 db.exec(`INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind)
  SELECT 'other','other','2026-12-01',site,channel,row_count,total_qty,actor_id,created_at,report_kind FROM sales_imports;
  INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,amount,reported_amount,currency,actor_id,created_at)
  SELECT 'other','other','2026-12-01',site,channel,sku,qty,amount,reported_amount,currency,actor_id,created_at FROM sales_records;
  INSERT INTO erp_sale_links SELECT fact_id,'other',created_at FROM erp_sale_links LIMIT 1`);
 assert.equal(check().ok,false);
});
