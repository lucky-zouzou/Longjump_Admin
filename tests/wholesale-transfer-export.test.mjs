import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {fixture} from './fixtures.mjs';
import {loadWholesaleExportSnapshot} from '../lib/wholesale-export.mjs';
import {warehouseSheets} from '../lib/wholesale-outbound.mjs';
import {wholesaleExportSheets,toWholesaleWorkbook} from '../lib/wholesale-finance.mjs';

const options={month:'2026-09',asOfDate:'2026-09-30',exportedAt:'2026-09-30T00:00:00Z',orderId:'B',version:1};
function pending(){
 return {actor:{role:'财务'},orders:[{
  id:'B',order_no:'ORDER-B',version:1,status:'partial',workflow_version:2,customer:{name:'B'},
  items:[{id:'bag',sku:'BAG',name:'Tote',qty:9,shipped_qty:3,amount:900,unit_price:100}],
  transfers:[{itemId:'bag',qty:4,shipped:1,remaining:3,location:'SECRET A',custodian:'SECRET A',orderNo:'SECRET A'}],
  workflow:{mode:'credit',warehouse:'Jakarta',releaseInstruction:{no:'R2'},releaseReason:''}
 }]};
}

test('混合单同一 SKU 分批交接，仓库只备未发仓库份额，指令分列且不带退货客户信息',()=>{
 const snapshot=pending();
 const prep=warehouseSheets(snapshot,{...options,mode:'prepare'});
 assert.equal(prep[0].rows[0][8],3);
 assert.equal(prep[0].rows[0][10],300);
 assert.match(prep[0].note,/已排除仓外/);
 for(const mode of ['instruction','confirmation']){
  const doc=warehouseSheets(snapshot,{...options,mode});
  assert.deepEqual(doc[1].rows[0].slice(-2),[3,3]);
  assert.doesNotMatch(JSON.stringify(doc),/SECRET/);
  if(mode==='instruction')assert.match(doc[0].note,/仓外直转.*gudang/);
 }
 snapshot.orders[0].workflow.releaseReason='未足额';
 assert.throws(()=>warehouseSheets(snapshot,{...options,mode:'instruction'}),/未足额/);
});

test('仓外直转覆盖剩余件数，禁止重复备货，超额也不生成指令',()=>{
 const snapshot=pending();
 snapshot.orders[0].items[0].shipped_qty=6;
 assert.throws(()=>warehouseSheets(snapshot,{...options,mode:'prepare'}),/无需仓库备货/);
 assert.throws(()=>warehouseSheets(snapshot,{...options,mode:'prepare',language:'id'}),/Gudang tidak perlu/);
 const doc=warehouseSheets(snapshot,{...options,mode:'instruction'});
 assert.deepEqual(doc[1].rows[0].slice(-2),[0,3]);
 assert.match(JSON.stringify(doc),/无需仓库发货/);
 assert.doesNotMatch(JSON.stringify(doc),/Jakarta|SECRET/);
 snapshot.orders[0].items[0].shipped_qty=7;
 assert.throws(()=>warehouseSheets(snapshot,{...options,mode:'instruction'}),/直转数量/);
});

test('不同销售只读取本单。两次直转和一次仓库出库在财务报表各计一次，仓库报表只列实际出库',async t=>{
 const f=fixture(),{sqlite,users,db}=f;
 t.after(()=>sqlite.close());
 const item=id=>sqlite.prepare('SELECT id FROM wholesale_order_items WHERE order_id=?').get(id).id;
 const a=await f.create({qty:4});await f.approve(a);await f.ship(a,4,'2026-08-10');
 const b=await f.create({who:users.sales2,items:[{sku:'BAG-A',qty:6,unitPrice:120000}]});
 const when='2026-09-02',source=JSON.stringify([{channel:'TikTok',qty:3}]);
 sqlite.prepare("INSERT INTO wholesale_returns(id,order_id,order_item_id,qty,amount,resellable,allocations_json,business_date,proof_ref,reason,actor_id,created_at) VALUES('origA',?,?,3,300000,1,?,?,'RET','TEST',?,?)")
  .run(a,item(a),source,when,users.admin.id,when);
 sqlite.prepare("INSERT INTO wholesale_offsite_returns VALUES('origA','SECRET A','PRIVATE',?,?)").run(users.admin.id,when);
 sqlite.prepare("INSERT INTO wholesale_transfer_reservations VALUES(?,'origA',3,?,?)").run(item(b),users.admin.id,when);
 sqlite.prepare("UPDATE wholesale_orders SET status='partial' WHERE id=?").run(b);
 for(const [id,qty,direct] of [['T1',1,true],['T2',2,true],['W',1,false]]){
  const json=JSON.stringify([{channel:'TikTok',qty}]);
  sqlite.prepare("INSERT INTO wholesale_shipments(id,order_id,shipment_no,business_date,carrier,warehouse,actor_id,created_at) VALUES(?,?,?,?,'TR','Jakarta',?,?)").run(id,b,id,when,users.supply.id,when);
  sqlite.prepare("INSERT INTO wholesale_shipment_items VALUES(?,?,?,?,?,?)").run(id,id,item(b),qty,qty*120000,json);
  if(direct)sqlite.prepare("INSERT INTO wholesale_transfer_shipments VALUES(?,?,'origA',?,?)").run(id,item(b),qty,json);
  sqlite.prepare("UPDATE wholesale_order_items SET shipped_qty=shipped_qty+? WHERE id=?").run(qty,item(b));
 }
 const personal=await loadWholesaleExportSnapshot(db,users.sales2);
 assert.deepEqual(personal.orders.map(o=>o.id),[b]);
 assert.doesNotMatch(JSON.stringify(personal),/SECRET A|PRIVATE|origA/);
 assert.equal(personal.orders[0].transfers[0].shipped,3);
 assert.equal(personal.orders[0].transfers[0].remaining,0);
 const all=await loadWholesaleExportSnapshot(db,users.finance);
 const rows=warehouseSheets(all,{...options,mode:'outbound'})[0].rows;
 assert.deepEqual(rows.map(row=>row[3]),['W']);
 for(const language of ['zh','id']){
  const sheets=wholesaleExportSheets(all,{...options,mode:'month',language});
  const deliveries=sheets[3],returns=sheets[6],sku=sheets[2];
  assert.equal(deliveries.rows.length,3);
  assert.equal(deliveries.rows.reduce((n,r)=>n+r[15],0),480000);
  assert.equal(returns.rows.length,1);
  assert.equal(returns.rows[0][13],300000);
  assert.match(returns.rows[0][14],language==='id'?/Retur di luar gudang/:/仓外退货/);
  assert.deepEqual(sku.rows.map(row=>row.slice(-2)).sort(),[[0,3],[3,0]]);
  const deliveryRows=deliveries.rows.filter(row=>row[9]!=='W');
  assert.ok(deliveryRows.every(row=>row[16].includes(language==='id'?'Pengalihan':'直转')&&!row[19].includes('TikTok')));
  const workbook=toWholesaleWorkbook(XLSX,sheets,language);
  const saved=XLSX.read(XLSX.write(workbook,{type:'buffer',bookType:'xlsx'}),{type:'buffer'});
  assert.equal(saved.Sheets[returns.name].O2.v,returns.rows[0][14]);
 }
 const aug=wholesaleExportSheets(all,{...options,mode:'month',month:'2026-08'});
 assert.doesNotMatch(JSON.stringify(aug),/直转|仓外退货/);
});
