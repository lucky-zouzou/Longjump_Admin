import {outboundDirectoryD1,resolveOutboundWarehouse} from './qianyi-warehouse-map.mjs';

// A shipment can be recorded before its ERP bill is available. Never invent a
// bill, truncate an identifier or turn a stale selection into a new mapping.
export async function shipmentReference(db,localName,input,fail){
 const {erpBillNumber='',erpWarehouse='',erpWarehouseId=''}=input;
 if([erpBillNumber,erpWarehouse,erpWarehouseId].some(v=>typeof v!=='string'||v.trim().length>160||/\p{Cc}/u.test(v)))
  fail(400,'请核对千易出库单号和仓库名称，最多各 160 个字符');
 const bill=erpBillNumber.trim(),name=erpWarehouse.trim(),id=erpWarehouseId.trim();
 const directory=await outboundDirectoryD1(db);
 if(!directory.enabled){
  if(id)fail(409,'千易仓库已变更，请刷新后重新选择印尼仓库');
  return {bill,warehouse:name};
 }
 const assigned=resolveOutboundWarehouse(directory,localName);
 const selected=name?resolveOutboundWarehouse(directory,name):null;
 if((name&&!selected)||(id&&selected?.id!==id))
  fail(409,'千易仓库已变更，请刷新后重新选择印尼仓库');
 if(assigned&&selected&&assigned.id!==selected.id)
  fail(409,'所选千易仓库与实际发货仓映射不一致，请核对派仓');
 return {bill,warehouse:assigned?.name||selected?.name||''};
}
