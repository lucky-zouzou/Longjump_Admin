// Run with Node 24 from the project root. The only database is the in-memory
// fixture. Optionally pass a trusted baseline checkout to compare the two builds.
// The timed region excludes seeding, module imports and result comparisons.
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const load=(n,d=process.cwd())=>import(pathToFileURL(resolve(d,n+'.mjs')).href);
const {fixture}=await load('tests/fixtures');
const {db,users,sqlite}=fixture();
const now=new Date();
const {zeroSalesSites,localDay,shiftDay}=await load('lib/promotion-model');
const date=localDay(now,'印尼');
const sku=i=>'SKU-'+String(i).padStart(4,'0');
const cc={印尼:'IDR',马来西亚:'MYR',越南:'VND',泰国:'THB',菲律宾:'PHP'};
const add=(q)=>{const s=sqlite.prepare(q);return (...args)=>s.run(...args)};
const product=add('INSERT INTO sku_settings (sku,name,updated_at) VALUES (?,?,?)');
const stock=add('INSERT INTO inventory_balances(site,channel,sku,qty,updated_at) VALUES(?,?,?,?,?)');
const batch=add("INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind) VALUES(?,?,?,?,?,?,?,? ,?,'complete')");
const sale=add("INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,currency,reported_amount,ad_cost,actor_id,created_at) VALUES(?,?,?,?,?,?,1,?,100,NULL,?,?)");
const action=add("INSERT INTO business_actions (id,site,channel,sku,kind,snapshot_json,due_at,review_at,opened_at,updated_at) VALUES(?,?,?,?,'loss',?,?,?,?,?)");
const cost=add("INSERT INTO product_cost_versions (id,sku,site,version,total,currency,basis,effective_date,source_json,import_id,reason,actor_id,actor_name,created_at) VALUES(?,?,?,1,20000,'CNY','landed',?,'{}','test','test',?,'test',?)");
const n=220;let count=0;
sqlite.exec('BEGIN');
for(let i=0;i<n;i++)product(sku(i),sku(i),date);
for(const site of zeroSalesSites){
 for(let i=0;i<n;i++)cost(site+i,sku(i),site,date,users.admin.id,date);
 for(const ch of ['TikTok','Shopee']){
  for(let i=0;i<n;i++){
   stock(site,ch,sku(i),i%90,date);
   const snap={condition:'verify',financeDays:Array.from({length:7},(_,k)=>({date:shiftDay(date,-k-1),status:'unknown'})),curve:'x'.repeat(6000)};
   action(site+ch+i,site,ch,sku(i),JSON.stringify(snap),date,date,date,date);
  }
  for(let j=1;j<=28;j++){
   const at=shiftDay(date,-j),id=site+ch+at;
   batch(id,id,at,site,ch,100,100,users.admin.id,at);
   for(let i=0;i<100;i++)sale('sale'+count++,id,at,site,ch,sku(i),cc[site],users.admin.id,at);
  }
 }
}
sqlite.exec('COMMIT;PRAGMA optimize;');
console.log({saleRows:count,sites:zeroSalesSites.length,channels:2,skus:n});
const ref=process.argv[2]||process.cwd();
const candidates=[];
for(const path of new Set([resolve(ref),process.cwd()])){
 const {readEvidenceWorkbench}=await load('lib/evidence-workbench',path);
 const {workspaceTasks}=await load('lib/workspace-tasks',path);
 const {readClearanceZeroSales}=await load('lib/clearance-zero-sales',path);
 const account=users.admin;
 candidates.push({
   evidence:()=>readEvidenceWorkbench(db,account,now,{summary:true}),
   // A fresh adapter bypasses per-db memoization, but reads the same database.
   navigation:()=>workspaceTasks({...db},account),
   list:()=>readClearanceZeroSales(db,account,date.slice(0,7),now)
 });
}
for (const label of Object.keys(candidates[0])) {
 const results=candidates.map(()=>[]);
 console.log(label,'baseline first when specified, warmup excluded');

 for(let n=0;n<6;n++){
   let reference;
   const order=[...candidates.keys()];
   for(const i of n%2?order.reverse():order){
     const t=performance.now(),r=await candidates[i][label](),elapsed=performance.now()-t;
     const json=JSON.stringify(r);
     const digest=createHash('sha256').update(json).digest('hex');
     if(reference)assert.equal(digest,reference,label+' output changed');
     reference=digest;
     if(n>0)results[i].push(Math.round(elapsed*10)/10);
   }
 }
 for(const [index,samples] of results.entries()){
   console.log({version:index===results.length-1?'local':'baseline',samples,medianMs:[...samples].sort((a,b)=>a-b)[2]});
 }
}
sqlite.close();
