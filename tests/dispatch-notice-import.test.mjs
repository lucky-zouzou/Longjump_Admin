import test from 'node:test';
import assert from 'node:assert/strict';
import * as X from 'xlsx';
import {dispatchImportFixture} from './dispatch-import-fixture.mjs';
import {race} from './system-fixture.mjs';
import {previewDispatchImport,commitDispatchImport,parseDispatchReallocation} from '../lib/dispatch-notice-import.mjs';
import {issueDispatchNotice,changeDispatch,readFactoryDocuments,dispatchAvailability} from '../lib/factory-documents.mjs';
import {IMPORT_SCHEMAS,readImportSheet,validateImportRows} from '../lib/tabular-import.mjs';
const setup=async(t,options)=>{const f=await dispatchImportFixture(options);t.after(()=>f.sqlite.close());return f;};
const commit=async(f,rows,actor=f.users.supply)=>{const p=await previewDispatchImport(f.db,actor,rows);assert.equal(p.ok,true,JSON.stringify(p));return commitDispatchImport(f.db,actor,{rows,sourceKey:p.sourceKey,fileName:'TEST.xlsx'});};

test('Excel/CSV模板严格解析日期、行号、SKU、重复、公式和数量',()=>{
 const columns=IMPORT_SCHEMAS.dispatchNotice.columns,values={noticeNo:'N',orderRef:'P',site:'印尼',channel:'TikTok',warehouseName:'W',shippingDate:'2026-12-03',receiver:'R',phone:'0123456789',address:'A',sku:'BAG-A',qty:3,demandBasis:'核对实际订单'};
 const workbook=X.utils.book_new(),ws=X.utils.aoa_to_sheet([columns.map(c=>c.label),columns.map(c=>values[c.key]??'')]);X.utils.book_append_sheet(workbook,ws,'导入数据');
 for(const bookType of ['xlsx','csv']){const reloaded=X.read(X.write(workbook,{bookType,type:'buffer'}),{type:'buffer',raw:true});const parsed=readImportSheet(X,'dispatchNotice',reloaded,reloaded.SheetNames[0]);assert.deepEqual(parsed.errors,[]);assert.equal(parsed.rows[0].phone,'0123456789');assert.equal(parsed.rows[0]._row,2);}
 const bad=validateImportRows('dispatchNotice',[values,{...values,qty:1.2},{...values,noticeNo:'Other',shippingDate:'2026-02-30'},values]);assert.equal(bad.errors.length,3);
 ws.F2={t:'n',v:46359,z:'yyyy/m/d'};assert.equal(readImportSheet(X,'dispatchNotice',workbook,'导入数据').errors.length,0);
 ws.A2={t:'s',v:'N',f:'CONCAT("N")'};assert.throws(()=>readImportSheet(X,'dispatchNotice',workbook,'导入数据'),/公式/);
 assert.throws(()=>parseDispatchReallocation('随便调30'),/格式/);
});
test('同通知多SKU、多通知共享订单均原子提交，保留审核且不写库存或海运',async t=>{
 const f=await setup(t),stock=f.sqlite.prepare('SELECT * FROM inventory_balances').all();
 const rows=[f.row(),f.row({_row:3,sku:'BAG-B',qty:2}),f.row({_row:4,noticeNo:'TEST-IMPORT-2',qty:2})];
 const preview=await previewDispatchImport(f.db,f.users.supply,rows);assert.equal(preview.ok,true);assert.equal(preview.notices.length,2);assert.equal(preview.totalQty,7);assert.equal(f.count(),0);
 const result=await commitDispatchImport(f.db,f.users.supply,{rows,sourceKey:preview.sourceKey,fileName:'TEST.xlsx'});assert.equal(result.count,2);
 const notices=f.sqlite.prepare('SELECT * FROM factory_dispatch_notices').all();assert.ok(notices.every(n=>n.approval_status==='pending'));assert.equal(JSON.parse(notices[0].items_json).length,2);
 assert.equal((await readFactoryDocuments(f.db,f.factory)).notices.length,0);assert.deepEqual(f.sqlite.prepare('SELECT * FROM inventory_balances').all(),stock);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM transport_batches').get().n,0);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='批量导入发货通知'").get().n,1);
 await assert.rejects(commitDispatchImport(f.db,f.users.supply,{rows,sourceKey:preview.sourceKey}),/已存在/);assert.equal(f.count(),2);
});
test('多采购单按唯一单号匹配，不跨订单借用SKU',async t=>{
 const f=await setup(t,{separate:true}),list=f.sqlite.prepare('SELECT i.sku,p.order_ref FROM series_production_order_items i JOIN series_production_orders o ON o.id=i.production_order_id JOIN series_purchase_orders p ON p.id=o.purchase_order_id').all();
 const rows=list.map((i,k)=>f.row({...i,orderRef:i.order_ref,noticeNo:'MULTI-'+k,_row:k+2}));assert.equal((await commit(f,rows)).count,2);
 const wrong=await previewDispatchImport(f.db,f.users.supply,[f.row({orderRef:list[0].order_ref,sku:list[1].sku,noticeNo:'BAD'})]);assert.equal(wrong.ok,false);assert.match(wrong.errors[0].message,/这张订单/);assert.equal(f.count(),2);
});
test('任意错误整批拒绝，逐行报告订单、仓库、SKU和同单表头冲突',async t=>{
 const f=await setup(t),rows=[f.row(),f.row({_row:3,noticeNo:'B',orderRef:'UNKNOWN'}),f.row({_row:4,noticeNo:'C',warehouseName:'UNKNOWN'}),f.row({_row:5,noticeNo:'D',sku:'UNKNOWN'}),f.row({_row:6,sku:'BAG-B',receiver:'OTHER'})];
 const p=await previewDispatchImport(f.db,f.users.supply,rows);assert.equal(p.ok,false);assert.deepEqual(p.errors.map(e=>e.row),[3,4,5,6]);assert.equal(p.notices.length,0);
 await assert.rejects(commitDispatchImport(f.db,f.users.supply,{rows,sourceKey:'fake'}),/整批未提交/);assert.equal(f.count(),0);
});
test('缺质检、未启用工厂、越权及超出已批准总量不能导入',async t=>{
 const f=await setup(t,{complete:false});let p=await previewDispatchImport(f.db,f.users.supply,[f.row()]);assert.match(p.errors[0].message,/质检/);
 for(const actor of [f.factory,f.users.finance,f.users.indonesia,f.users.sales])await assert.rejects(previewDispatchImport(f.db,actor,[f.row()]),e=>e.status===403);
 p=await previewDispatchImport(f.db,f.users.supply2,[f.row()]);assert.match(p.errors[0].message,/本人可处理/);
 const g=await setup(t);g.sqlite.prepare("UPDATE users SET active=0 WHERE id='factory-1'").run();p=await previewDispatchImport(g.db,g.users.supply,[g.row()]);assert.match(p.errors[0].message,/工厂账号/);assert.equal(g.count(),0);
});
test('同批多通知累计数量、目的地份额与调出来源全部校验',async t=>{
 const f=await setup(t);
 let p=await previewDispatchImport(f.db,f.users.supply,[f.row({qty:11})]);assert.match(p.errors[0].message,/超过可发/);
 p=await previewDispatchImport(f.db,f.users.supply,[f.row({qty:4}),f.row({_row:3,noticeNo:'B',qty:4})]);assert.equal(p.ok,false);assert.match(p.errors[0].message,/站点渠道/);
 p=await previewDispatchImport(f.db,f.users.supply,[f.row({qty:8,reallocationText:'印尼/Shopee:5'})]);assert.equal(p.ok,false);
 const result=await commit(f,[f.row({qty:8,reallocationText:'印尼/Shopee:2'}),f.row({_row:3,noticeNo:'SH',channel:'Shopee',warehouseName:'Shopee测试仓',qty:2})]);assert.equal(result.count,2);assert.equal((await dispatchAvailability(f.db,f.orders[0].id)).find(i=>i.sku==='BAG-A').available,0);
 const n=f.sqlite.prepare("SELECT * FROM factory_dispatch_notices WHERE notice_no='TEST-IMPORT-1'").get();await changeDispatch(f.db,f.users.admin,{action:'reviewNotice',noticeId:n.id,version:n.version,decision:'approve',reason:'测试核对份额调拨',reallocationConfirmed:true});assert.equal(f.sqlite.prepare('SELECT approval_status FROM factory_dispatch_notices WHERE id=?').get(n.id).approval_status,'approved');
});
test('匹配后文件修改、余量变化或负责人改变必须重新匹配',async t=>{
 const f=await setup(t),rows=[f.row()],p=await previewDispatchImport(f.db,f.users.supply,rows);
 await assert.rejects(commitDispatchImport(f.db,f.users.supply,{rows:[f.row({qty:2})],sourceKey:p.sourceKey}),/重新匹配/);
 const item=f.sqlite.prepare("SELECT id FROM series_production_order_items WHERE sku='BAG-A'").get();
 await issueDispatchNotice(f.db,f.users.supply,{productionOrderId:f.orders[0].id,noticeNo:'MANUAL',warehouseId:'IMPORT-TK',shippingDate:rows[0].shippingDate,receiver:'R',phone:'P',address:'A',demandBasis:'测试手动占用',items:[{itemId:item.id,qty:1}]});
 await assert.rejects(commitDispatchImport(f.db,f.users.supply,{rows,sourceKey:p.sourceKey}),/重新匹配/);assert.equal(f.count(),1);
});
test('中途数据库失败整批回滚，竞争提交仅一次成功',async t=>{
 const f=await setup(t),rows=[f.row(),f.row({_row:3,noticeNo:'FAIL',sku:'BAG-B'})],p=await previewDispatchImport(f.db,f.users.supply,rows);
 f.sqlite.exec("CREATE TRIGGER test_import_fail BEFORE INSERT ON factory_dispatch_notices WHEN NEW.notice_no='FAIL' BEGIN SELECT RAISE(ABORT,'guard_test_import'); END;");
 await assert.rejects(commitDispatchImport(f.db,f.users.supply,{rows,sourceKey:p.sourceKey}),/变化/);assert.equal(f.count(),0);assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='提交发货通知待管理员审批'").get().n,0);f.sqlite.exec('DROP TRIGGER test_import_fail');
 const [one,two]=await race(f,()=>commitDispatchImport(f.db,f.users.supply,{rows,sourceKey:p.sourceKey}),()=>commitDispatchImport(f.db,f.users.supply,{rows,sourceKey:p.sourceKey}));assert.equal(Number(one.ok)+Number(two.ok),1);assert.equal(f.count(),2);
});
