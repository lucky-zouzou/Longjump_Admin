'use client';
import {useId} from 'react';
import {resolveOutboundWarehouse} from '../lib/qianyi-warehouse-map.mjs';
import {useWholesaleLanguage} from './wholesale-language';

type Directory={enabled:boolean;warehouses:{id:string;name:string}[];aliases:{alias:string;warehouseId:string;warehouse:string}[]};
type Props={
 directory?:Directory;localName:string;warehouse:string;bill:string;disabled:boolean;
 onChange:(field:'erpBillNumber'|'erpWarehouse',value:string)=>void;
};

// Keep the local dispatch instruction editable even when the warehouse still
// needs verification. A confirmed directory offers the exact ERP spelling.
export function DispatchWarehouseInput({directory,value,onChange,readOnly=false}:{
 directory?:Directory;value:string;onChange:(name:string)=>void;readOnly?:boolean;
}){
 const id=useId(),choices=!readOnly&&directory?.enabled?directory.warehouses:[];
 return <>
  <input required maxLength={160} readOnly={readOnly} list={choices.length?id:undefined} value={value} onChange={e=>onChange(e.target.value)}/>
  {choices.length>0&&<datalist id={id}>{choices.map(w=><option key={w.id} value={w.name}/>)}</datalist>}
 </>;
}

export function shipmentWarehouse(directory:Directory|undefined,localName:string,warehouse:string){
 if(!directory?.enabled)return {erpWarehouse:warehouse};
 const match=resolveOutboundWarehouse(directory,localName)||resolveOutboundWarehouse(directory,warehouse);
 return {erpWarehouse:match?.name||warehouse,erpWarehouseId:match?.id||''};
}

export default function OutboundFields({directory,localName,warehouse,bill,disabled,onChange}:Props){
 const {t}=useWholesaleLanguage();
 const assigned=directory?.enabled&&resolveOutboundWarehouse(directory,localName);
 return <>
  <label className="wh-field"><span>{assigned?t("千易仓库 · 已匹配"):t("千易仓库名称（选填）")}</span>
   {directory?.enabled?<select disabled={disabled||!!assigned||!directory.warehouses.length} value={assigned?assigned.name:warehouse}
    onChange={e=>onChange('erpWarehouse',e.target.value)}>
    <option value="">{directory.warehouses.length?t("请选择印尼仓库"):t("暂无已核定的印尼仓库")}</option>
    {directory.warehouses.map(w=><option key={w.id} value={w.name}>{w.name}</option>)}
   </select>:<input maxLength={160} disabled={disabled} value={warehouse} onChange={e=>onChange('erpWarehouse',e.target.value)}/>}
  </label>
  <label className="wh-field"><span>{t("千易出库单号（选填）")}</span><input autoComplete="off" maxLength={160} disabled={disabled} value={bill} onChange={e=>onChange('erpBillNumber',e.target.value)}/></label>
 </>;
}
