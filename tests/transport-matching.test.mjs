import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {previewTransportImport} from '../lib/transport-import.mjs';
import {parseImportGrid} from '../lib/tabular-import.mjs';

const row = {_row:7, orderRef:'PO-1', sku:'BAG-A', site:'马来西亚', channel:'Shopee', warehouseName:'马来虾皮到货仓', qty:5, packingNo:'PL-001'};

function setup(t) {
  const {sqlite, db, users} = fixture();
  t.after(() => sqlite.close());
  const run = (sql, ...args) => sqlite.prepare(sql).run(...args);
  const stamp = '2026-12-12';
  run('INSERT INTO warehouses(id,code,name,site,channel,created_at,updated_at) VALUES(?,?,?,?,?,?,?)','WH','WH',row.warehouseName,row.site,row.channel,stamp,stamp);
  for (const i of [1,2]) {
    run(`INSERT INTO series_purchase_orders(id,month,series_name,total_qty,sku_count,approval_id,creator_id,created_at,updated_at,order_ref,assigned_supply_user_id,workflow_version)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,1)`, 'po'+i, '2026-12', '系列'+i, 10, 1, 'ap'+i, users.admin.id, stamp, stamp, 'PO-'+i, users.supply.id);
    run(`INSERT INTO series_production_orders(id,purchase_order_id,month,series_name,total_planned_qty,creator_id,created_at,updated_at,qc_status)
         VALUES(?,?,?,?,?,?,?,?,'passed')`, 'prod'+i, 'po'+i, '2026-12', '系列'+i, 10, users.admin.id, stamp, stamp);
    run(`INSERT INTO series_purchase_order_items(id,purchase_order_id,sku,ordered_qty,allocations_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`,
      'pitem'+i,'po'+i,row.sku,10,JSON.stringify([{site:row.site,channel:row.channel,qty:8},{site:'印尼',channel:'TikTok',qty:2}]),stamp,stamp);
    run(`INSERT INTO series_production_order_items(id,production_order_id,purchase_order_item_id,sku,planned_qty,produced_qty,created_at,updated_at) VALUES(?,?,?,?,10,10,?,?)`,
      'item'+i,'prod'+i,'pitem'+i,row.sku,stamp,stamp);
  }
  function pack(i, status = 'confirmed') {
    const first = {itemId:'item'+i, sku:row.sku, qty:2};
    run(`INSERT INTO factory_dispatch_notices(id,notice_no,production_order_id,purchase_order_id,factory_user_id,supply_user_id,site,channel,warehouse_id,warehouse_name,
      shipping_date,receiver,receiver_phone,receiver_address,items_json,status,packing_no,packing_json,created_by,created_at,updated_at)
      VALUES(?,?,?,?,'factory',?,?,?,'WH',?,?,'收件人','123','地址',?,?,?,?,?,?,?)`, 'n'+i, 'N'+i, 'prod'+i, 'po'+i, users.supply.id, row.site, row.channel,
      row.warehouseName,stamp,JSON.stringify([{...first,qty:5}]),status,'PL-00'+i,JSON.stringify({rows:[first,{...first,qty:3}]}),users.supply.id,stamp,stamp);
  }
  const preview = (rows, mode = 'standard', actor = users.supply) => previewTransportImport(db,actor,{mode,rows});
  return {run, pack, preview, users};
}

test('匹配保留原行号，未知订单和错误仓库给出候选，缺单号也必须人工确认',async t => {
  const {preview, pack} = setup(t);
  const parsed = parseImportGrid('transport', [[], ['SKU','站点','渠道','数量','目的仓'],[row.sku,row.site,row.channel,5,'马来虾皮发货仓']]);
  assert.deepEqual(parsed.errors, []);
  const p = await preview(parsed.rows);
  assert.equal(p.ok, false);
  assert.equal(p.errors[0].row, 3);
  assert.deepEqual(p.errors[0].orders.map(x => x.orderRef).sort(), ['PO-1','PO-2']);
  assert.ok(p.errors[0].warehouses.includes(row.warehouseName));
  pack(1);
  const unknown = await preview([{...row,orderRef:'P00-1',packingNo:'PL-2026-12-055'}]);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.errors[0].row, row._row);
  assert.equal(unknown.errors[0].orders[0].orderRef, 'PO-1');
  assert.deepEqual(unknown.errors[0].packingNos,['PL-001']);
  const warehouse = await preview([{...row,warehouseName:'错仓'}]);
  assert.deepEqual(warehouse.errors[0].warehouses,[row.warehouseName]);
  assert.equal(warehouse.errors[0].orders,undefined);
  assert.equal(warehouse.errors[0].packingNos,undefined);
  const real = await preview([{...row,orderRef:''}]);
  assert.deepEqual(real.errors[0].orders.map(o => o.orderRef), ['PO-1']);
});

test('同批逐张匹配装箱汇总数量、订单和仓库，任一张变更或有号无号混用都不能直接保存',async t => {
  const {preview, pack, run} = setup(t);
  pack(1); pack(2);
  const second = {...row,_row:19,orderRef:'PO-2',packingNo:'PL-002'};
  const p = await preview([row, second]);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.equal(p.totalQty, 10);
  assert.deepEqual(p.payload.notices,[{noticeId:'n1',noticeVersion:1},{noticeId:'n2',noticeVersion:1}]);
  assert.equal(p.payload.noticeId, undefined);
  for (const change of [{qty:4},{warehouseName:'第二仓'},{orderRef:row.orderRef},{packingNo:''}]) {
    const bad = await preview([row, {...second,...change}]);
    assert.equal(bad.ok, false);
    assert.equal(bad.errors[0].row, 19);
  }
  run("UPDATE factory_dispatch_notices SET version=2 WHERE id='n2'");
  assert.notEqual((await preview([row,second])).sourceKey, p.sourceKey);
});

test('线下补录保留原单归属和份额，拒绝系统装箱号、混号、占用冲突、未质检、取消及越权',async t => {
  const {preview, pack, run, users} = setup(t);
  const first = {...row,packingNo:'EXT-001',qty:3};
  const second = {...first,_row:21,orderRef:'PO-2'};
  pack(1, 'packing_submitted');
  const waiting = await preview([row]);
  assert.match(waiting.errors[0].message,/尚未复核/);
  assert.equal(waiting.errors[0].packingNos,undefined);
  const p = await preview([first,second], 'offline');
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.deepEqual(p.rows.map(r => [r._row,r.productionId,r.itemId,r.warehouseId,r.packingNo]),[[7,'prod1','item1','WH',first.packingNo],[21,'prod2','item2','WH',first.packingNo]]);
  assert.equal(p.payload.notices, undefined);
  assert.equal((await preview(p.rows,'offline')).sourceKey,p.sourceKey);
  assert.equal((await preview([first,second])).ok,false);
  for (const patch of [{packingNo:'pl-001'},{packingNo:''},{packingNo:'EXT-2'},{qty:4},{qty:6}]) {
    const bad = await preview([{...first,...patch},second],'offline');
    assert.equal(bad.ok,false);
    assert.equal(bad.errors[0].packingNos,undefined);
  }
  const split = await preview([{...first,qty:4}],'offline');
  assert.match(split.errors[0].message,/剩余份额/);
  assert.equal((await preview([first], 'offline', {...users.supply,id:'other'})).ok, false);
  assert.equal((await preview([first], 'offline', users.admin)).ok, true);
  run("UPDATE series_production_order_items SET dispatch_allocations_json=? WHERE id='item2'",JSON.stringify([{site:row.site,channel:row.channel,qty:10}]));
  assert.notEqual((await preview([first,second],'offline')).sourceKey,p.sourceKey);
  run("UPDATE series_production_orders SET qc_status='pending' WHERE id='prod2'");
  assert.equal((await preview([second],'offline')).ok,false);
  run("UPDATE series_production_orders SET status='cancelled',qc_status='passed' WHERE id='prod2'");
  assert.equal((await preview([second],'offline')).ok,false);
});

test('跨订单有余量时提示拆单并逐单列出上限，仍有缺口时明确差额，不更改文件数量',async t=>{
  const {preview,run}=setup(t);
  const source={...row,orderRef:'P00-1',packingNo:'PL-2026-12-055',qty:14};
  const split=await preview([source],'offline');
  assert.equal(split.ok,false);
  assert.match(split.errors[0].message,/合计可覆盖/);
  assert.equal(split.errors[0].orders,undefined);
  run("UPDATE series_production_orders SET qc_status='pending' WHERE id='prod2'");
  const shortage=await preview([source],'offline');
  assert.equal(shortage.ok,false);
  assert.match(shortage.errors[0].message,/PO-1 可发 8 件/);
  assert.match(shortage.errors[0].message,/还差 6 件/);
  assert.equal(shortage.totalQty,0);
  assert.equal(source.qty,14);
});

test('马来西亚跨系列外部装箱号：按原始行提示错仓和订单缺口，切换补录仍不能超发',async t=>{
  const {preview,run}=setup(t);
  const lines=['H001-2-BLACK-M','H001-2-BLUE-M','H001-2-WHITE-M','H028-2-BLACK-M'].map((sku,i)=>{
    const po=i===3?2:1, qty=i===3?70:140, stamp='2026-12-12';
    run('INSERT INTO series_purchase_order_items(id,purchase_order_id,sku,ordered_qty,allocations_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
      'p'+sku,'po'+po,sku,qty,JSON.stringify([{site:row.site,channel:row.channel,qty}]),stamp,stamp);
    run('INSERT INTO series_production_order_items(id,production_order_id,purchase_order_item_id,sku,planned_qty,produced_qty,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
      'i'+sku,'prod'+po,'p'+sku,sku,qty,qty,stamp,stamp);
    return {...row,_row:3+i,orderRef:'P00-1',warehouseName:'马来虾皮发货仓',packingNo:'PL-2026-12-055',sku,qty:[210,280,280,210][i]};
  });
  const standard=await preview(lines);
  assert.equal(standard.ok,false);
  assert.deepEqual(standard.errors.map(e=>e.row),[3,4,5,6]);
  assert.ok(standard.errors.every(e=>e.warehouses.includes('马来虾皮到货仓')&&e.message.includes('线下补录')));
  const history=await preview(lines,'offline');
  assert.equal(history.ok,false);
  assert.match(history.errors[0].message,/PO-1 可发 140 件.*还差 70 件/);
  assert.match(history.errors[3].message,/PO-2 可发 70 件.*还差 140 件/);
  assert.equal(history.totalQty,0);
});
