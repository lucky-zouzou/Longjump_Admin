"use client";
import {useWholesaleLanguage} from './wholesale-language';
import {orderWarehouseLimit,orderOffsiteLimit,orderStockLimit} from './wholesale-order-limits.mjs';

export {orderWarehouseLimit,orderOffsiteLimit,orderStockLimit};

type Props={
  sku:string;
  qty:string;
  customerId?:string;
  product?:Record<string,unknown>;
  busy:boolean;
  onAdjust:(qty:string)=>void;
};

export function OrderStockLine({sku,qty,customerId,product,busy,onAdjust}:Props){
  const {language,fmt}=useWholesaleLanguage(),tr=(zh:string,id:string)=>language==='id'?id:zh;
  if(!sku)return null;
  const warehouse=orderWarehouseLimit(product),offsite=orderOffsiteLimit(product,customerId);
  const limit=orderStockLimit(product,customerId),requested=Number(qty),short=requested-limit;
  const useTransfer=offsite>0&&requested>(warehouse??0);
  const action=tr(`改为 ${fmt(limit)} 件`,`Ubah ke ${fmt(limit)} unit`);
  return <div className="wh-order-cap" data-short={short>0||!limit}>
    <strong>{warehouse===null&&!offsite?tr('仓库库存待核实','Stok gudang belum terverifikasi'):
      tr(`可申请 ${fmt(limit)} 件`,`Bisa diajukan ${fmt(limit)} unit`)}</strong>
    {offsite>0&&<small>{tr('仓库','Gudang')} {warehouse===null?tr('待核实','Belum terverifikasi'):fmt(warehouse)}
      {' · '}{tr('仓外可直转','Transfer langsung')} {fmt(offsite)}</small>}
    {useTransfer&&<small>{!customerId?tr('选择客户后核对直转上限','Pilih pelanggan untuk mengecek batas transfer'):
      tr('供应链需确认直转批次','Rantai pasok perlu mengonfirmasi lot transfer')}</small>}
    {short>0&&Number.isSafeInteger(requested)&&warehouse!==null&&<span>{tr(`缺 ${fmt(short)} 件`,`Kurang ${fmt(short)} unit`)}</span>}
    {short>0&&limit>0&&<button className="btn" type="button" disabled={busy} aria-label={sku+' · '+action} onClick={()=>onAdjust(String(limit))}>{action}</button>}
    {!limit&&<small>{tr('请移除、换款或等待库存更新','Hapus, ganti SKU, atau tunggu pembaruan stok')}</small>}
  </div>;
}
