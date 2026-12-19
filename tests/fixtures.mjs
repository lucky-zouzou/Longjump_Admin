import { DatabaseSync } from "node:sqlite";
import { readdirSync,readFileSync } from "node:fs";
import { indonesiaDate,mutateWholesale } from "../lib/wholesale.mjs";

// Migrate once per test worker. Only the empty schema and migration seeds are
// reused. Each test still gets a separate in-memory database and transactions.
// Older Node 24 builds without SQLite serialization run the full migrations.
let migratedSchema;
export function fixture({catalogPrices=true,workflowVersion=1}={}){
  const sqlite=new DatabaseSync(":memory:");sqlite.exec("PRAGMA foreign_keys=ON");
  if(migratedSchema)sqlite.deserialize(migratedSchema);
  else{
    for(const file of readdirSync(new URL("../drizzle/",import.meta.url)).filter(f=>f.endsWith(".sql")).sort())sqlite.exec(readFileSync(new URL(`../drizzle/${file}`,import.meta.url),"utf8"));
    if(typeof sqlite.serialize==='function'&&typeof sqlite.deserialize==='function')migratedSchema=sqlite.serialize();
  }
  class Statement{constructor(sql,args=[]){this.sql=sql;this.args=args;}bind(...args){return new Statement(this.sql,args);}async first(){return sqlite.prepare(this.sql).get(...this.args)??null;}async all(){return {results:sqlite.prepare(this.sql).all(...this.args),success:true,meta:{}};}async run(){const r=sqlite.prepare(this.sql).run(...this.args);return {success:true,meta:{changes:Number(r.changes)}};}}
  const db={prepare:sql=>new Statement(sql),batch:async statements=>{sqlite.exec("BEGIN IMMEDIATE");try{const result=[];for(const s of statements)result.push(await (/^\s*SELECT/i.test(s.sql)?s.all():s.run()));sqlite.exec("COMMIT");return result;}catch(error){sqlite.exec("ROLLBACK");throw error;}}};
  const users={sales:{id:"sales-1",role:"销售",name:"印尼销售甲",site:"印尼"},sales2:{id:"sales-2",role:"销售",name:"印尼销售乙",site:"印尼"},admin:{id:"admin-1",role:"管理员",name:"管理员"},supply:{id:"supply-1",role:"供应链",name:"供应链甲"},supply2:{id:"supply-2",role:"供应链",name:"供应链乙"},finance:{id:"finance-1",role:"财务",name:"财务"},malaysia:{id:"my-ops",role:"运营",name:"马来运营",site:"马来西亚",channel:"TikTok"},indonesia:{id:"id-ops",role:"运营",name:"印尼运营",site:"印尼",channel:"TikTok"}};
  for(const u of Object.values(users))sqlite.prepare("INSERT INTO users (id,email,name,role,site,channel,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)").run(u.id,`${u.id}@example.test`,u.name,u.role,u.site??null,u.channel??null,"2026-01-01","2026-01-01");
  for(const sku of ["BAG-A","BAG-B"])sqlite.prepare("INSERT INTO sku_settings (sku,name,updated_at) VALUES (?,?,?)").run(sku,sku,"2026-01-01");
  // General workflow fixtures use valid approved quotes; pricing tests opt out explicitly.
  if(catalogPrices)for(const sku of ["BAG-A","BAG-B"])sqlite.prepare("INSERT INTO wholesale_prices(id,sku,version,status,purchase_minor,freight_minor,tax_minor,inbound_minor,standard_markup_bp,minimum_markup_bp,rounding,standard_price,minimum_price,valid_until,cost_reference,reason,actor_id,actor_name,created_at) VALUES (?,?,1,'published',8000000,0,0,0,2500,1250,100,100000,90000,'2099-12-31','TEST-ONLY','测试核价记录','admin-1','管理员','2026-01-01')").run('test-price-'+sku,sku);
  const stock=(sku,a,b,site="印尼")=>{for(const [ch,n] of [["TikTok",a],["Shopee",b]])sqlite.prepare("INSERT INTO inventory_balances (site,channel,sku,qty,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(site,channel,sku) DO UPDATE SET qty=excluded.qty").run(site,ch,sku,n,"2026-01-01");};
  stock("BAG-A",10,10);stock("BAG-B",10,10);stock("BAG-A",77,88,"马来西亚");
  const call=async(actor,action,payload={})=>{
    const result=await mutateWholesale(db,actor,{action,...(action==='customerCreate'?{companyShortName:'TEST 客户简称'}:{}),...payload,operationId:crypto.randomUUID()});
    // Historical regression fixtures: migration defaults already-existing orders to 1.
    if(workflowVersion===1&&action==='orderCreate')sqlite.prepare('UPDATE wholesale_orders SET workflow_version=1 WHERE id=?').run(result.id);
    return result;
  };
  const orderRow=id=>sqlite.prepare("SELECT * FROM wholesale_orders WHERE id=?").get(id);
  const change=(actor,id,action,payload={})=>call(actor,action,{orderId:id,version:orderRow(id).version,...payload});
  const create=async({qty=5,terms="credit",who=users.sales,items,invoice=true,businessDate="2026-08-01",saleType}={})=>{
    const c=await call(who,"customerCreate",{name:`测试客户-${crypto.randomUUID()}`,contact:"联系人",phone:"081200000",city:"Jakarta",address:"Test warehouse 1",salesUserId:who.id});
    const id=(await call(who,"orderCreate",{saleType:saleType||"cash",customerId:c.id,site:"印尼",businessDate,paymentTerms:terms,dueDate:"2027-01-01",invoiceRequired:invoice,items:items??[{sku:"BAG-A",qty,unitPrice:100000}]})).id;
    if(!saleType)sqlite.prepare("UPDATE wholesale_orders SET sale_type='legacy',payment_terms=? WHERE id=?").run(terms,id);
    return id;
  };
  const approve=id=>change(users.admin,id,"orderApprove",{supplyUserId:users.supply.id,stockBasisConfirmed:true,reason:"已核对客户账期和独立库存"});
  const ship=(id,qty,date=indonesiaDate(),extra={})=>change(users.supply,id,"orderShip",{items:[{itemId:sqlite.prepare("SELECT id FROM wholesale_order_items WHERE order_id=?").get(id).id,qty}],businessDate:date,carrier:"测试承运商",warehouse:"印尼仓",trackingNo:"TEST-TRACK",handoverConfirmed:true,...extra});
  return {sqlite,db,users,stock,call,change,orderRow,create,approve,ship};
}

// Explicitly seed an existing pre-migration order for historical account/service
// regressions. Modern API regression tests never call this helper.
export function historicalWholesaleOrder(f,id){
 f.sqlite.prepare('UPDATE wholesale_orders SET workflow_version=1 WHERE id=?').run(id);
}
