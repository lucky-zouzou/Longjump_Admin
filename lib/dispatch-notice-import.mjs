import {validateImportRows} from './tabular-import.mjs';
import {rows,parse,fail,today} from './purchase-documents.mjs';
import {prepareDispatchNotice} from './factory-documents.mjs';
import {atomicBatch,guardStatement} from './atomic.mjs';

const shared=['orderRef','site','channel','warehouseName','shippingDate','receiver','phone','address','demandBasis','instructions'];
const access=actor=>{if(!['管理员','供应链'].includes(actor.role))fail(403,'仅供应链负责人和管理员可导入发货通知');};
export function parseDispatchReallocation(value){
 if(!value)return [];
 const parts=value.split(/[;；]/).map(s=>s.trim()).filter(Boolean);
 if(!parts.length||parts.length>10)throw Error('调出来源最多填写10组');
 return parts.map(part=>{
  const match=/^(马来西亚|印尼|泰国|越南|菲律宾)\s*\/\s*(TikTok|Shopee)\s*[:：]\s*([1-9]\d*)$/.exec(part);
  if(!match||!Number.isSafeInteger(Number(match[3])))throw Error('调出来源格式为“印尼/Shopee:30”，多组用分号分隔');
  return {site:match[1],channel:match[2],qty:Number(match[3])};
 });
}
async function digest(value){const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');}

async function prepareImport(db,actor,input){
 access(actor);
 let parsed;try{parsed=validateImportRows('dispatchNotice',input);}catch(error){fail(400,error.message);}
 const errors=[...parsed.errors],groups=new Map();
 const orders=await rows(db,`SELECT p.id,p.order_ref,p.factory_name,p.assigned_supply_user_id,COALESCE(p.quantity_document_json,p.document_json) document_json,o.id production_id,o.qc_status FROM series_purchase_orders p JOIN series_production_orders o ON o.purchase_order_id=p.id ${actor.role==='供应链'?'WHERE p.assigned_supply_user_id=?':''}`,actor.role==='供应链'?[actor.id]:[]);
 const warehouses=await rows(db,'SELECT id,name,site,channel FROM warehouses WHERE active=1');
 const itemCache=new Map();
 for(const row of parsed.rows){
  try{
   const matches=orders.filter(o=>o.order_ref===row.orderRef||parse(o.document_json,{}).number===row.orderRef);
   if(matches.length!==1)throw Error(matches.length?'采购订单号对应多张系统订单，无法唯一匹配，请联系管理员核对':'未匹配到本人可处理的系统采购订单，请核对订单号及负责人');
   const order=matches[0];/* The shared preparation validates qualified stock and production per line. */
   const destinations=warehouses.filter(w=>w.site===row.site&&w.channel===row.channel&&w.name===row.warehouseName);
   if(destinations.length!==1)throw Error('站点、渠道和目的仓未唯一匹配到启用中的仓库');
   if(row.shippingDate<today())throw Error('计划发货日不能早于今天；历史实发请使用对应历史流程');
   if(!itemCache.has(order.production_id))itemCache.set(order.production_id,await rows(db,'SELECT id,sku FROM series_production_order_items WHERE production_order_id=?',[order.production_id]));
   const matchedItems=itemCache.get(order.production_id).filter(i=>i.sku===row.sku);
   if(matchedItems.length!==1)throw Error(`${row.sku}未唯一匹配到这张订单的明细，不能使用其他订单的SKU`);
   const reallocation=parseDispatchReallocation(row.reallocationText);
   let group=groups.get(row.noticeNo);
   if(group&&shared.some(key=>group.first[key]!==row[key]))throw Error('同一通知单号的订单、目的仓、收货资料、发货日和数量依据必须一致');
   if(!group){group={first:row,productionOrderId:order.production_id,warehouseId:destinations[0].id,factoryName:order.factory_name,items:[],rowNumbers:[]};groups.set(row.noticeNo,group);}
   group.items.push({itemId:matchedItems[0].id,qty:row.qty,cartonSpec:row.cartonSpec,cartons:row.cartons,qrCode:row.qrCode,remark:row.remark,reallocation});group.rowNumbers.push(row._row);
  }catch(error){errors.push({row:row._row,message:error.message});}
 }
 if(groups.size>50)errors.push({row:0,message:'每次最多导入50张通知单，请拆分文件'});
 // Never silently import only the valid subset of a file.
 if(errors.length)return {ok:false,errors,notices:[]};
 const context={reservations:new Map()},prepared=[],notices=[],signatures=[];
 for(const group of groups.values()){
  const {first,productionOrderId,warehouseId,items,rowNumbers,factoryName}=group;
  const payload={...first,productionOrderId,warehouseId,items};
  try{
   const result=await prepareDispatchNotice(db,actor,payload,null,context);prepared.push(result);
   signatures.push({payload,signature:result.signature});
   notices.push({noticeNo:first.noticeNo,orderRef:first.orderRef,productionOrderId,factoryName,site:first.site,channel:first.channel,warehouseName:first.warehouseName,shippingDate:first.shippingDate,receiver:first.receiver,phone:first.phone,address:first.address,demandBasis:first.demandBasis,instructions:first.instructions,rowNumbers,items:result.signature.items,totalQty:items.reduce((s,i)=>s+i.qty,0)});
  }catch(error){if(error.status&&![400,409].includes(error.status))throw error;for(const row of rowNumbers)errors.push({row,message:`${first.noticeNo}：${error.message}`});}
 }
 if(errors.length)return {ok:false,errors,notices:[]};
 return {ok:true,errors:[],notices,rowCount:parsed.rows.length,totalQty:notices.reduce((s,n)=>s+n.totalQty,0),sourceKey:await digest({actorId:actor.id,day:today(),signatures}),prepared};
}
export async function previewDispatchImport(db,actor,input){const preview=await prepareImport(db,actor,input);delete preview.prepared;return preview;}
export async function commitDispatchImport(db,actor,payload){
 const result=await prepareImport(db,actor,payload.rows);
 if(!result.ok)fail(400,'整批未提交：'+result.errors.slice(0,5).map(e=>`第${e.row}行 ${e.message}`).join('；'));
 if(!payload.sourceKey||payload.sourceKey!==result.sourceKey)fail(409,'订单、可发数量或文件内容已变化，请重新匹配后提交');
 const batchId='dispatch_import_'+crypto.randomUUID(),stamp=new Date().toISOString();
 await atomicBatch(db,[...result.prepared.flatMap(p=>p.statements),
  guardStatement(db,actor,'importDispatchNotices','1=1',[],batchId,{fileName:String(payload.fileName||'').slice(0,200),rowCount:result.rowCount,notices:result.prepared.map(p=>p.id)}),
  db.prepare('INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)').bind('audit_'+crypto.randomUUID(),'批量导入发货通知','factory_document',batchId,JSON.stringify({fileName:String(payload.fileName||'').slice(0,200),notices:result.notices.map((n,i)=>({id:result.prepared[i].id,noticeNo:n.noticeNo,orderRef:n.orderRef,rows:n.rowNumbers})),rowCount:result.rowCount,totalQty:result.totalQty}),actor.id,actor.name,stamp)]);
 return {ok:true,count:result.notices.length,rowCount:result.rowCount,totalQty:result.totalQty,ids:result.prepared.map(p=>p.id)};
}
