import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {observe} from '../scripts/qianyi-release-status.mjs';

test('release observer only reports scheduled source evidence from this activation, never a stale count or private data',t=>{
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 db.exec("CREATE TABLE qianyi_settings(id,sync_enabled,actor_id); INSERT INTO qianyi_settings VALUES(1,0,'actor');"+
  "CREATE TABLE qianyi_runs(id,status,started_at,finished_at,summary_json);"+
  "CREATE TABLE qianyi_snapshots(kind,scope,count,run_id,fetched_at,from_date,to_date,payload_json)");
 const check=()=>observe(db,'2026-12-31');
 assert.equal(check().status,'disabled');
 db.exec('UPDATE qianyi_settings SET sync_enabled=1');
 const run=db.prepare("INSERT INTO qianyi_runs VALUES(?,'partial',?,'2026-12-31',?)");
 run.run('old','2026-12-30','{"sources":{}}');
 run.run('manual','2026-12-31','{"sourceOnly":true,"sources":{}}');
 assert.equal(check().status,'waiting');
 run.run('current','2026-12-31','{"sources":{}}');
 const insert=db.prepare("INSERT INTO qianyi_snapshots VALUES(?,?,?,?,NULL,NULL,NULL,?)");
 insert.run('extra','orderCost',142,'current','private');
 insert.run('extraState','orderCost',1,'current','[{"status":"success","issues":3}]');
 insert.run('extra','orderPickup',233,'old','private');
 insert.run('extraState','orderPickup',1,'current','[{"status":"failed","message":"private","code":"SERVICE_TYPE_NOT_ALLOW"}]');
 insert.run('extraState','lazadaTrade',1,'current','[{"status":"skipped"}]');
 insert.run('extraState','stockDaily',1,'old','[{"status":"success"}]');
 insert.run("extra","supplyTracking",1,"current",JSON.stringify([{occurrences:2,orderNumber:"private",onlineOrderId:"private",trackingNumber:"private"}]));
 insert.run("extraState","supplyTracking",1,"current",JSON.stringify([{status:"success",issues:1}]));
 db.exec('PRAGMA query_only=ON');
 const report=check();
 assert.equal(report.sources.length,22);
 assert.deepEqual({...report.sources.find(x=>x.key==="supplyTracking").checks},{repeated:1,noTracking:0,noOrder:0,noOnline:0,noStatus:0,mismatch:0});
 assert.deepEqual(report.sources[0],{key:'orderCost',status:'success',rows:142,issues:3});
 assert.deepEqual(report.sources[1],{key:'orderPickup',status:'failed',code:'SERVICE_TYPE_NOT_ALLOW'});
 assert.equal(report.sources.find(x=>x.key==='lazadaTrade').status,'skipped');
 assert.equal(report.sources.find(x=>x.key==='stockDaily').status,'unverified');
 assert.doesNotMatch(JSON.stringify(report),/private|233|actor/);
});
