// Synthetic end-to-end control totals at the size of one operating-profit export.
// fixture() uses an isolated in-memory database. No connector or production writes.
import assert from 'node:assert/strict';
import {fixture} from '../tests/fixtures.mjs';
import {mutateQprofit} from '../lib/qprofit-ledger.mjs';
import {readQprofit} from '../lib/qprofit-report.mjs';
import {parseProfitSheet} from '../lib/qprofit-import.mjs';

const shops=[['印尼','IDR'],['泰国','THB'],['马来西亚','MYR'],['菲律宾','PHP'],['越南','VND']]
 .flatMap(([site,currency],k)=>['Shopee','TikTok'].map((channel,i)=>({
  site,currency,channel,id:String(1000+k*2+i),name:site+channel
 })));
const pairs=16133;
function simulate(){
 const matrix=[['ERP单号','平台单号','店铺ID','平台','完成时间','是否预先单','原币种','订单收入','总成本',
  '店铺组','佣金','商品采购成本','头程成本','采购货值成本','系统SKU','数量','仓库']];
 const counts=new Map();
 for(let i=0;i<pairs;i++){
  const s=shops[i%shops.length];
  counts.set(s.currency,(counts.get(s.currency)||0)+1);
  for(const advance of [false,true])matrix.push([
   (advance?'C':'I')+i,'00001'+i,s.id,s.channel,advance?'2026-12-02':'2026-12-06',
   advance?'预先单':'匹配单',s.currency,advance?0:101.321,advance?-56.2534:0,
   s.site,advance?0:-5,advance?-52.3415:0,advance?-3.9119:0,advance?-52.3415:0,'TEST-'+i%40,1,'W1'
  ]);
 }
 const {rows,errors}=parseProfitSheet(matrix,shops);
 assert.deepEqual(errors,[]);
 assert.equal(rows.length,pairs*2);
 return {rows,counts};
}

const {sqlite,db,users}=fixture();
try{
 for(const s of shops)sqlite.prepare("INSERT INTO qianyi_shops VALUES(?,?,?,?,?,1,'NORMAL',?)")
  .run(s.id,s.name,s.site,s.channel,s.currency,'2026-12-31');
 const {rows,counts}=simulate();
 const upload=async()=>{
  const batchId=crypto.randomUUID(),total=Math.ceil(rows.length/500);
  const save=p=>mutateQprofit(db,users.finance,{...p,batchId});
  for(let index=0;index<total;index++)await save({action:'stage',index,total,rows:rows.slice(index*500,index*500+500)});
  const preview=await save({action:'preview'});
  assert.equal(preview.original.length,counts.size);
  for(const c of preview.original){
   const count=counts.get(c.currency);
   assert.deepEqual([c.count,c.income,c.signedCost,c.missingCost,c.missingIncome],[count*2,1013210*count/10000,-562534*count/10000,0,0]);
  }
  assert.deepEqual(await save({action:'commit'}),preview);
  return preview;
 };
 const first=await upload();
 assert.deepEqual([first.added,first.auto,first.pending,first.conflicts],[rows.length,pairs,0,0]);
 for(const dimension of ['order','shop','sku','owner','group']){
  const table=await readQprofit(db,users.finance,{from:'2026-12-01',to:'2026-12-31',dimension});
  assert.equal(table.totals.length,counts.size);
  for(const g of table.totals){
   const n=counts.get(g.currency);
   assert.deepEqual([g.count,g.cost,g.income,g.profit,g.pending],[n,562534*n/10000,1013210*n/10000,450676*n/10000,0]);
   if(dimension==='order')continue;
   assert.equal(table.rows.length,table.total);
   const subtotals=table.rows.filter(row=>row.currency===g.currency);
   for(const key of ['count','income','cost','profit']){
    assert.equal(subtotals.reduce((sum,r)=>sum+Math.round(r[key]*10000),0),Math.round(g[key]*10000));
   }
  }
 }
 const retry=await upload();
 assert.deepEqual([retry.added,retry.duplicates],[0,rows.length]);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM qprofit_records').get().n,rows.length);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM finance_documents').get().n,0);
 console.log({simulated:true,shops:shops.length,currencies:counts.size,rows:rows.length,pairs:first.auto,dimensions:5,reimportAdded:retry.added});
}finally{sqlite.close();}
