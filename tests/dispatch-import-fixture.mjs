import {systemFixture,svc,seedMonthly} from './system-fixture.mjs';
import {preparePurchase} from './factory-document-fixture.mjs';
import {REQUIRED_MONTHLY_SCOPES} from '../lib/rules.mjs';
import {today} from '../lib/purchase-documents.mjs';
export async function dispatchImportFixture({separate=false,complete=true}={}){
 const f=systemFixture();seedMonthly(f);f.sqlite.prepare('DELETE FROM approval_requests').run();
 f.factory={id:'factory-1',name:'工厂甲',role:'工厂'};
 if(separate)f.sqlite.prepare("UPDATE sku_settings SET product_series='第二系列' WHERE sku='BAG-B'").run();
 for(const scope of REQUIRED_MONTHLY_SCOPES)await svc.monthlySubmit({...f.users.indonesia,...scope},{month:'2026-09',...scope,...(scope.site==='印尼'?{items:['BAG-A','BAG-B'].map(sku=>({sku,qty:scope.channel==='TikTok'?6:4,name:sku}))}:{zeroDemand:true,zeroReason:'测试无需备货'})});
 await preparePurchase(f);await svc.submitPlan(f.users.supply,{month:'2026-09'});
 const approval=f.sqlite.prepare('SELECT * FROM approval_requests').get();await svc.decideApproval(f.users.admin,{approvalId:approval.id,version:1,decision:'approve',comment:'测试批准实际采购数量'});
 f.orders=f.sqlite.prepare('SELECT o.*,p.order_ref FROM series_production_orders o JOIN series_purchase_orders p ON p.id=o.purchase_order_id ORDER BY p.order_ref').all();
 for(const order of f.orders){
  const doc=await(await svc.exportProductionOrder(f.factory,{productionOrderId:order.id})).json();
  await svc.acceptProductionOrder(f.factory,{productionOrderId:order.id,promisedCompletionDate:today(),evidenceRef:'TEST-CONFIRM',note:'测试核对订单',orderReviewed:true,exportReceiptId:doc.exportReceiptId});
  if(complete){const items=f.sqlite.prepare('SELECT id FROM series_production_order_items WHERE production_order_id=?').all(order.id);await svc.completeProductionOrder(f.factory,{productionOrderId:order.id,items:items.map(i=>({id:i.id,producedQty:10})),evidenceRef:'TEST-FINISH',note:'测试生产完毕'});await svc.confirmProductionQc(f.users.supply,{productionOrderId:order.id,decision:'pass',evidenceRef:'TEST-QC',note:'测试质检合格'});}
 }
 const stamp=new Date().toISOString();for(const [id,channel] of [['IMPORT-TK','TikTok'],['IMPORT-SH','Shopee']])f.sqlite.prepare('INSERT INTO warehouses(id,site,channel,code,name,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(id,'印尼',channel,id,channel+'测试仓',stamp,stamp);
 f.row=(patch={})=>({_row:2,noticeNo:'TEST-IMPORT-1',orderRef:f.orders[0].order_ref,site:'印尼',channel:'TikTok',warehouseName:'TikTok测试仓',shippingDate:today(),receiver:'测试收货人',phone:'TEST-123',address:'TEST ONLY ADDRESS',sku:'BAG-A',qty:3,demandBasis:'测试已核对最新需求',cartonSpec:'30件/箱',...patch});
 f.count=()=>f.sqlite.prepare('SELECT COUNT(*) n FROM factory_dispatch_notices').get().n;
 return f;
}
