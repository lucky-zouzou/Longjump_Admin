import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {marketingSamplesFixture} from './marketing-samples-fixture.mjs';
import {readMarketingSamples} from '../lib/marketing-samples.mjs';
import {readWholesale,indonesiaDate} from '../lib/wholesale.mjs';
import {warehouseKey} from '../lib/qianyi-warehouse-map.mjs';

function configure(f,alias) {
 const warehouses=[
  {id:1,name:'Jakarta TikTok',country:'ID',status:'UNLOCK'},
  {id:2,name:'Surabaya',country:'ID',status:'UNLOCK'},
  {id:3,name:'Bangkok',country:'TH',status:'UNLOCK'},
  {id:4,name:'Jakarta OLD',country:'ID',status:'LOCK'},
  {id:5,name:'Jakarta NEW',country:'ID',status:'UNLOCK'},
 ];
 const rules=warehouses.slice(0,4).map(w=>({id:String(w.id),name:w.name,site:w.country==='ID'?'印尼':'泰国',allocation:'shared'}));
 const now=new Date().toISOString();
 f.sqlite.prepare("UPDATE qianyi_settings SET stock_source='qianyi',warehouse_rules_json=? WHERE id=1").run(JSON.stringify(rules));
 f.sqlite.prepare("INSERT INTO qianyi_runs(id,status,started_at) VALUES('stock-job','success',?)").run(now);
 f.sqlite.prepare("INSERT INTO qianyi_snapshots VALUES('warehouses','all','2026-11-01','2026-12-02',?,?,?,'stock-job')").run(JSON.stringify(warehouses),warehouses.length,now);
 f.sqlite.prepare("INSERT INTO qianyi_physical_stock VALUES('印尼','BAG-A',20,20,0,0,?,'stock-job',?,'stock-job','current')").run(now,now);
 for(const channel of ['TikTok','Shopee'])f.sqlite.prepare("INSERT INTO qianyi_quota_state VALUES('印尼','BAG-A',?,10,0,'','stock-job',?)").run(channel,now);
 f.sqlite.prepare("INSERT INTO qianyi_warehouse_aliases VALUES(?,?,'1','Jakarta TikTok','rev','stock-job',?,?)").run(warehouseKey(alias),alias,f.users.admin.id,now);
}

test('仓库发寄样时带入已确认的印尼仓，拦截不匹配仓库并保留本地派仓',async t=>{
 const f=marketingSamplesFixture();t.after(()=>f.sqlite.close());
 const {id}=await f.create();await f.approve(id);await f.assign(id);
 const local=f.sqlite.prepare("SELECT name FROM warehouses WHERE id=?").get(f.warehouseId).name;
 configure(f,local);
 const pending=await readMarketingSamples(f.db,f.users.supply2);
 assert.deepEqual(pending.outboundDirectory.warehouses.map(w=>w.name),['Jakarta TikTok','Surabaya']);
 for(const user of [f.users.supply,f.users.bd])assert.equal((await readMarketingSamples(f.db,user)).outboundDirectory,undefined);
 const before=f.stock();
 await assert.rejects(f.ship(id,4,{erpWarehouse:'Surabaya'}),/映射不一致/);
 await assert.rejects(f.ship(id,4,{erpWarehouse:'Bangkok'}),/重新选择印尼仓库/);
 await assert.rejects(f.ship(id,4,{erpWarehouse:'Jakarta TikTok',erpWarehouseId:'2'}),/重新选择印尼仓库/);
 assert.deepEqual(f.stock(),before);
 await f.ship(id,4,{erpBillNumber:' 000123 '});
 const s=f.shipment(id);
 assert.equal(s.erp_bill_number,'000123');assert.equal(s.erp_warehouse,'Jakarta TikTok');assert.equal(s.warehouse_name,local);
});

test('印尼批发发货选择核准仓，拦截过期、停用、跨国及伪造字段，未映射也能登记',async t=>{
 const f=fixture();t.after(()=>f.sqlite.close());
 const id=await f.create();await f.approve(id);configure(f,'Test alias');
 const month=indonesiaDate().slice(0,7);
 assert.equal((await readWholesale(f.db,f.users.sales,month)).outboundDirectory,undefined);
 assert.deepEqual((await readWholesale(f.db,f.users.supply,month)).outboundDirectory.warehouses.map(w=>w.id),['1','2']);
 for(const value of ['Bangkok','Jakarta OLD','Jakarta NEW','5','Jakarta'])await assert.rejects(f.ship(id,1,undefined,{erpWarehouse:value}),/重新选择印尼仓库/);
 await assert.rejects(f.ship(id,1,undefined,{erpBillNumber:'X'.repeat(161)}),/160/);
 await assert.rejects(f.ship(id,1,undefined,{erpWarehouse:['Surabaya']}),/160/);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM wholesale_shipments').get().n,0);
 await f.ship(id,1,undefined,{warehouse:'test  ALIAS'});
 await f.ship(id,1,undefined,{erpBillNumber:'000078',erpWarehouse:'Surabaya',erpWarehouseId:'2'});
 await f.ship(id,1);
 const shipments=f.sqlite.prepare('SELECT * FROM wholesale_shipments ORDER BY rowid').all();
 assert.deepEqual(shipments.map(s=>[s.erp_warehouse,s.erp_bill_number]),[['Jakarta TikTok',''],['Surabaya','000078'],['','']]);
});
