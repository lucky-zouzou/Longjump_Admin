import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {readOutboundHistory} from '../server/qianyi-log-history.mjs';

const warehouse={id:11,name:'印尼仓甲',country:'ID',status:'UNLOCK'};
const other={...warehouse,id:22,name:'印尼仓乙'};
const ship=(n,extra={})=>({
 shipmentKey:'sample:'+n,localHash:'hash-'+n,site:'印尼',warehouse:warehouse.name,
 warehouseId:'11',bill:'ERP-'+n,date:'2026-10-21',logDate:'',...extra,
});
const log=(bill,extra={})=>({
 uniqueId:1,warehouseName:warehouse.name,warehouseId:11,operateTime:'2026-10-21 12:00:00',
 sku:'BAG-A',inventoryBefore:3,inventoryAfter:2,inventoryDiff:-1,billNumber:bill,...extra,
});

function setup(t){
 const {sqlite:db}=fixture(),calls=[];
 t.after(()=>db.close());
 const today=new Date('2026-12-14T03:00:00Z');
 const run=(shipments,reply=()=>[],options={})=>readOutboundHistory({
  db,shipments,warehouses:[warehouse,other],fromDay:'2026-11-14',today,...options,
  c:{list:async(service,params,limit)=>{calls.push({service,params,limit});return reply(params);}},
 });
 return {db,calls,run,today};
}

test('同仓同日只查一次，保留同单号的撤回、删除和未知 SKU，绝不凭 SKU 与数量带入别单',async t=>{
 const {db,calls,run}=setup(t);
 const target=[log('ERP-1'),log('ERP-1',{uniqueId:2,inventoryBefore:2,inventoryAfter:3,inventoryDiff:1}),
  log('ERP-2',{uniqueId:3,isDeleted:1}),log('ERP-2',{uniqueId:4,sku:'UNKNOWN'})];
 const {groups,failed}=await run([ship(1),ship(1),ship(2)],()=>[...target,log('OTHER',{uniqueId:5})]);
 assert.equal(failed,0);
 assert.equal(groups.length,1);
 assert.deepEqual(groups[0].rows,target);
 assert.deepEqual(groups[0].bills,['ERP-1','ERP-2']);
 assert.equal(new Set(groups[0].scopes).size,2);
 assert.deepEqual(calls,[{service:'QUERY_INVENTORY_LOG_LIST',limit:20,params:{
  warehouseName:warehouse.name,inventoryType:'AVAILABLE',operateTimeFrom:'2026-10-21 00:00:00',
  operateTimeTo:'2026-10-22 00:00:00',createTimeFrom:'2026-10-21 00:00:00',createTimeTo:'2026-10-22 00:00:00',
 }}]);
 assert.equal(db.prepare("SELECT count(*) n FROM qianyi_snapshots WHERE kind='inventoryLogScan'").get().n,0);
 assert.equal(db.prepare('SELECT count(*) n FROM qianyi_inventory_logs').get().n,0);
});

test('指定流水日优先，只访问已核定且唯一的印尼仓，近期日期和不合法信息不额外查',async t=>{
 const {calls,run}=setup(t);
 const rows=[ship(1,{logDate:'2026-11-14'}),ship(2,{date:'2026-11-15'}),ship(3,{logDate:'2026-10-20'}),
  ship(4,{logDate:'2026-10-32'}),ship(5,{site:'越南'}),ship(6,{warehouseId:'22'}),ship(7,{bill:' '})];
 await run(rows);
 for(const warehouses of [[],[{...warehouse,country:'MY'}],[{...warehouse,status:'LOCK'}],[warehouse,{...other,id:warehouse.id}],[warehouse,{...other,name:warehouse.name}]]){
  await run([ship(8)],undefined,{warehouses});
 }
 assert.equal(calls.length,0);
 const {groups}=await run([ship(1,{logDate:'2026-10-31'}),ship(2,{warehouse:other.name,warehouseId:'22',logDate:'2026-10-31'})]);
 assert.deepEqual(new Set(groups.map(x=>x.w.id)),new Set([11,22]));
 assert.ok(groups.every(x=>x.from==='2026-10-31'&&x.to==='2026-11-01'));
});

test('空查一周后再试，指定补查、凭据更新或已有同仓同号旧流水随本轮重新读取',async t=>{
 const {db,run,today}=setup(t),s=ship(1);
 const {groups:[{scopes:[scope]}]}=await run([s]);
 db.exec("INSERT INTO qianyi_runs(id,status,started_at) VALUES('run','success','2026-12-13')");
 db.prepare("INSERT INTO qianyi_snapshots VALUES('inventoryLogScan',?,'2026-10-21','2026-10-22','[]',0,?,'run')").run(scope,today.toISOString());
 const next=async(options={},row=s)=>(await run([row],undefined,options)).groups.length;
 assert.equal(await next({today:'2026-12-21T02:59:59Z'}),0);
 assert.equal(await next({today:'2026-12-21T03:00:00Z'}),1);
 assert.equal(await next({shipmentKey:s.shipmentKey}),1);
 for(const patch of [{localHash:'updated'},{bill:'ERP-9'},{logDate:'2026-10-22'},{warehouse:other.name,warehouseId:'22'}]){
  assert.equal(await next({},ship(1,patch)),1);
 }
 db.prepare("INSERT INTO qianyi_inventory_logs VALUES('k','22',?,'印尼','BAG-A',?,-1,'2026-10-21','hash','{}','run','2026-11-01')").run(other.name,s.bill);
 assert.equal(await next(),0);
 db.prepare("UPDATE qianyi_inventory_logs SET warehouse_id='11',warehouse_name=?").run(warehouse.name);
 assert.equal(await next(),1);
});

test('限量轮转且人工补查优先，异常窗口不保留部分结果也不拖累其他仓日',async t=>{
 const {run,calls,today}=setup(t);
 const pending=Array.from({length:9},(_,i)=>ship(i,{date:'2026-10-0'+(i+1)}));
 for(let i=0;i<9;i++){
  const failed=await run(pending,()=>{throw Error('PRIVATE');},{today:new Date(+today+i*6*3600_000)});
  assert.deepEqual(failed,{groups:[],failed:4});
 }
 assert.equal(new Set(calls.map(c=>c.params.operateTimeFrom)).size,9);
 const last=pending.at(-1);
 const forced=await run(pending,undefined,{shipmentKey:last.shipmentKey});
 assert.equal(forced.groups.length,4);
 assert.deepEqual(forced.groups[0].bills,[last.bill]);
 const second=ship(2,{warehouseId:'22',warehouse:other.name});
 for(const bad of [log('ERP-1',{warehouseId:22}),log('ERP-1',{operateTime:'2026-10-25'}),log('ERP-1',{warehouseName:other.name})]){
  const partial=await run([ship(1),second],p=>p.warehouseName===warehouse.name?[log('ERP-1'),bad]:[]);
  assert.equal(partial.failed,1);
  assert.equal(partial.groups.length,1);
  assert.deepEqual(partial.groups[0].bills,['ERP-2']);
 }
});
