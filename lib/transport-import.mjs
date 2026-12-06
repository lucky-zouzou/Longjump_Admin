import {hasPermission} from './permissions.mjs';
import {readFactoryDocuments,packingTransportContext} from './factory-documents.mjs';
import {validateImportRows} from './tabular-import.mjs';
import {TransportVoidError} from './transport-void.mjs';
const fail=(status,message)=>{throw new TransportVoidError(status,message);};
export async function previewTransportImport(db,actor,p){
 if(!hasPermission(actor.role,'transport.create'))fail(403,'当前岗位没有创建海运权限');
 let parsed;try{parsed=validateImportRows('transport',p.rows);}catch(e){fail(400,e.message);}if(parsed.errors.length)return {ok:false,errors:parsed.errors};
 const data=await readFactoryDocuments(db,actor),warehouses=(await db.prepare('SELECT * FROM warehouses WHERE active=1').all()).results||[];
 const errors=[],matched=[],grouped=new Map(),seen=new Set();let notice=null;
 const packingNos=[...new Set(parsed.rows.map(r=>r.packingNo).filter(Boolean))];
 if(packingNos.length>1||packingNos.length&&parsed.rows.some(r=>!r.packingNo))return {ok:false,errors:[{row:2,message:'一批仅支持一张已复核装箱单，所有明细须填写相同装箱单号；不同装箱单请分批导入'}]};
 if(packingNos.length){const ns=(await db.prepare('SELECT * FROM factory_dispatch_notices WHERE packing_no=?').bind(packingNos[0]).all()).results||[];if(ns.length!==1)return {ok:false,errors:[{row:2,message:'装箱单号未唯一匹配'}]};notice=ns[0];try{await packingTransportContext(db,actor,{noticeId:notice.id,noticeVersion:notice.version});}catch(e){return {ok:false,errors:[{row:2,message:e.message}]};}}
 for(const r of parsed.rows){try{
  const orders=data.orders.filter(o=>(o.orderRef||o.document?.number||o.id)===r.orderRef);if(orders.length!==1)throw Error('采购订单号未唯一匹配，请下载系统参考表核对');
  const order=orders[0],items=order.available.filter(i=>i.sku===r.sku);if(items.length!==1)throw Error('该 SKU 不属于此订单或存在重复明细');const item=items[0];
  if(order.workflowVersion===1&&!notice)throw Error('新版订单须填写已复核装箱单号，不能跳过发货通知及装箱审核');
  const ws=warehouses.filter(w=>(w.name===r.warehouseName||w.code===r.warehouseName)&&w.site===r.site&&w.channel===r.channel);if(ws.length!==1)throw Error('目的仓与站点、渠道未唯一匹配');
  const key=[item.itemId,r.site,r.channel,ws[0].id].join('|');if(seen.has(key))throw Error('同订单、SKU、目的仓重复，请合并为一行');seen.add(key);
  if(notice&&(notice.production_order_id!==order.productionId||notice.site!==r.site||notice.channel!==r.channel||notice.warehouse_id!==ws[0].id))throw Error('订单或目的地与已复核装箱单不一致');
  const input=grouped.get(item.itemId)||{productionOrderItemId:item.itemId,shippedQty:0,allocations:[]};input.shippedQty+=r.qty;input.allocations.push({site:r.site,channel:r.channel,warehouseId:ws[0].id,qty:r.qty});grouped.set(item.itemId,input);
  if(!notice){if(input.shippedQty>item.available)throw Error(`累计数量超过订单剩余可发 ${item.available} 件`);const scopeQty=input.allocations.filter(a=>a.site===r.site&&a.channel===r.channel).reduce((n,a)=>n+a.qty,0),quota=item.allocations.filter(a=>a.site===r.site&&a.channel===r.channel).reduce((n,a)=>n+a.qty,0);if(scopeQty>quota)throw Error(`目的地剩余份额 ${quota} 件，不足 ${scopeQty} 件；请先申请调整站点份额并获批`);}
  matched.push({...r,warehouseId:ws[0].id,itemId:item.itemId,available:item.available,allocations:item.allocations});
 }catch(e){errors.push({row:r._row,message:`${r.orderRef} / ${r.sku}：${e.message}`});}}
 const items=[...grouped.values()];
 if(notice&&!errors.length){const expected=await packingTransportContext(db,actor,{noticeId:notice.id,noticeVersion:notice.version});if(items.length!==expected.items.length||items.some(i=>!expected.items.some(e=>e.productionOrderItemId===i.productionOrderItemId&&e.shippedQty===i.shippedQty)))errors.push({row:2,message:'导入 SKU 和数量须完整匹配已复核装箱清单，不能漏行或改量'});}
 const canonical=JSON.stringify({matched,items,notice:notice?{id:notice.id,version:notice.version}:null});const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical));
 return {ok:errors.length===0,errors,rows:matched,totalQty:items.reduce((n,i)=>n+i.shippedQty,0),sourceKey:Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join(''),payload:{items,...(notice?{noticeId:notice.id,noticeVersion:notice.version}:{})}};
}
