'use client';
import {useState} from 'react';
import {useWholesaleLanguage} from './wholesale-language';

type Item={id:string;sku:string;qty:number;shipped_qty:number};
type Lot={returnId:string;sku:string;location:string;custodian:string;orderNo:string;customerId:string;date:string;qty:number;available:number;reserved:number;received:number;shipped:number;destinations?:{orderNo:string;shipped:number;remaining:number}[]};
type Transfer={itemId:string;returnId:string;orderNo?:string;sku:string;location?:string;custodian?:string;qty:number;shipped:number;remaining:number};
type Choice={returnId:string;qty:string};
type Selections=Record<string,Choice>;

export function transferChoices(items:Item[],customerId:string,lots:Lot[],selected:Selections){
 const rows=items.map(item=>{
  const options=lots.filter(l=>l.sku===item.sku&&l.customerId!==customerId&&l.available>0);
  const choice=selected[item.id];
  const lot=options.find(l=>l.returnId===choice?.returnId);
  const max=Math.min(item.qty,lot?.available||0);
  const qty=choice?Number(choice.qty):0;
  const invalid=!!choice&&(!lot||!Number.isSafeInteger(qty)||qty<1||qty>max);
  return {item,options,choice,lot,max,qty,invalid};
 });
 const sources=rows.flatMap(({item,choice,qty,invalid})=>choice&&!invalid?[{itemId:item.id,returnId:choice.returnId,qty}]:[]);
 return {rows:rows.filter(r=>r.options.length||r.choice),sources,invalid:rows.some(r=>r.invalid),
  needsStock:rows.some(({qty,item})=>qty!==item.qty)};
}

export function useTransferSelection(items:Item[],customerId:string,lots:Lot[]=[],resetStock:()=>void){
 const [selected,setSelected]=useState<Selections>({});
 const [confirmed,setConfirmed]=useState(false);
 const {rows,sources,invalid,needsStock}=transferChoices(items,customerId,lots,selected);
 function choose(itemId:string,choice?:Choice){
  const next={...selected};
  if(choice)next[itemId]=choice;else delete next[itemId];
  setSelected(next);setConfirmed(false);resetStock();
 }
 return {rows,choose,confirmed,setConfirmed,needsStock,
  blocked:invalid||!!sources.length&&!confirmed,
  payload:sources.length?{transferSources:sources,transferConfirmed:confirmed}:{}};
}

export function TransferSelection({selection}:{selection:ReturnType<typeof useTransferSelection>}){
 const {t}=useWholesaleLanguage();
 const {rows,choose,confirmed,setConfirmed,payload}=selection;
 if(!rows.length)return null;
 return <section className="wh-direct">
  <h5>{t('仓外退货直转')}</h5>
  {rows.map(({item,options,choice,lot,max,qty,invalid})=><div key={item.id} className="wh-direct-line">
   <label className="wh-field"><span>{item.sku} · {t('申请 {0} 件',[item.qty])}</span>
    <select value={choice?.returnId||''} onChange={e=>{
     const selected=options.find(l=>l.returnId===e.target.value);
     choose(item.id,selected?{returnId:selected.returnId,qty:String(Math.min(item.qty,selected.available))}:undefined);
    }}>
     <option value="">{t('全部从仓库发货')}</option>
     {choice&&!lot&&<option value={choice.returnId} disabled>{t('此批次已不可用，请重选')}</option>}
     {options.map(l=><option key={l.returnId} value={l.returnId}>{l.orderNo} · {l.date} · {l.location} · {l.custodian} · {t('可转 {0} 件',[l.available])}</option>)}
    </select>
   </label>
   {choice&&lot&&<label className="wh-field"><span>{t('直转件数')}</span>
    <input type="number" min="1" step="1" required max={max} value={choice.qty} onChange={e=>choose(item.id,{...choice,qty:e.target.value})}/>
   </label>}
   {invalid?<span className="wh-warning" role="alert">{lot?t('可转 {0} 件',[max]):t('此批次已不可用，请重选')}</span>:
    choice&&<strong>{t('仓库发 {0} 件',[item.qty-qty])}</strong>}
  </div>)}
  {payload.transferSources&&<label className="wh-check"><input type="checkbox" required checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>{t('已核实直转货源、数量及成交价，直转部分不占仓库库存')}</label>}
 </section>;
}

export function TransferProgress({rows}:{rows?:Transfer[]}){
 const {t}=useWholesaleLanguage();
 if(!rows?.length)return null;
 return <section className="wh-direct"><h5>{t('仓外退货直转')}</h5>
  {rows.map(r=><p key={r.itemId+':'+r.returnId}><strong>{r.sku}</strong> · {[r.orderNo,r.location,r.custodian].filter(Boolean).join(' · ')} {t('已转 {0} 件 · 待转 {1} 件',[r.shipped,r.remaining])}</p>)}
 </section>;
}

export function OffsiteLedger({lots}:{lots?:Lot[]}){
 const {t,fmt}=useWholesaleLanguage();
 const [search,setSearch]=useState('');
 if(!lots?.length)return null;
 const sum=(field:'available'|'reserved'|'shipped')=>fmt(lots.reduce((n,r)=>n+r[field],0));
 const q=search.trim().toLowerCase();
 const rows=lots.filter(r=>[r.orderNo,r.sku,r.location,r.custodian].some(v=>v?.toLowerCase().includes(q)));
 return <details className="wh-offsite-ledger">
  <summary><strong>{t('仓外退货')}</strong> · {t('可转 {0} 件',[sum('available')])} · {t('已预留 {0} 件',[sum('reserved')])} · {t('已直转 {0} 件',[sum('shipped')])}</summary>
  <input type="search" placeholder={t('查原单、SKU、存放点或保管人')} aria-label={t('查原单、SKU、存放点或保管人')} value={search} onChange={e=>setSearch(e.target.value)}/>
  <div className="table-wrap"><table><thead><tr>{['退货原单','SKU','存放点','保管人','仓外收回','已预留','已直转','已返仓','可直转','转往订单'].map(h=><th key={h}>{t(h)}</th>)}</tr></thead>
   <tbody>{rows.map(r=><tr key={r.returnId}><td>{r.orderNo}<small>{r.date}</small></td><td>{r.sku}</td><td>{r.location}</td><td>{r.custodian}</td>
    <td>{fmt(r.qty)}</td><td>{fmt(r.reserved)}</td><td>{fmt(r.shipped)}</td><td>{fmt(r.received)}</td><td><strong>{fmt(r.available)}</strong></td><td>
     {r.destinations?.length?r.destinations.map(d=><small key={d.orderNo}>{d.orderNo} · {t('已转 {0} 件 · 待转 {1} 件',[d.shipped,d.remaining])}</small>):'—'}
    </td></tr>)}</tbody>
  </table></div>
  {!rows.length&&<p className="wh-empty">{t('未找到符合条件的仓外退货')}</p>}
 </details>;
}

export function splitRemaining(items:Item[],transfers:Transfer[]=[]){
 const held=new Map<string,number>();
 for(const t of transfers)held.set(t.itemId,(held.get(t.itemId)||0)+t.remaining);
 const rows=items.map(i=>{
  const total=i.qty-i.shipped_qty,direct=held.get(i.id)||0;
  return {...i,direct,warehouse:total-direct};
 });
 return {rows,hasDirect:rows.some(r=>r.direct>0),hasWarehouse:rows.some(r=>r.warehouse>0)};
}

type ReceiptProps={
 info:Pick<Lot,'available'|'reserved'|'location'|'custodian'|'shipped'|'received'>&{canReceive?:boolean;receipts?:{business_date:string;qty:number;warehouse:string;proof_ref:string;proof_line?:number}[]};
 orderId:string;version:number;returnId:string;date:string;today:string;busy:boolean;
 mutate:(action:string,payload:Record<string,unknown>)=>Promise<boolean>;
};
export function OffsiteReceipt({info,orderId,version,returnId,date,today,busy,mutate}:ReceiptProps){
 const {t}=useWholesaleLanguage();
 const [confirmed,setConfirmed]=useState(false);
 return <>
  <small>{[info.location,info.custodian].filter(Boolean).join(' · ')}</small>
  <small>{t('可转 {0} 件',[info.available])} · {t('已预留 {0} 件',[info.reserved])} · {t('已直转 {0} 件',[info.shipped])} · {t('已返仓 {0} 件',[info.received])}</small>
  {info.receipts?.map(r=><small key={[r.business_date,r.warehouse,r.proof_ref,r.proof_line].join('/')}>{r.business_date} · {r.warehouse} · {t('已返仓 {0} 件',[r.qty])} · {r.proof_ref} · {t('凭证行号')} {r.proof_line??1}</small>)}
  {info.canReceive&&info.available>0&&<details className="wh-direct-receipt">
   <summary>{t('余货返仓')}</summary>
   <form onSubmit={async e=>{
    e.preventDefault();
    if(!confirmed||busy)return;
    const form=e.currentTarget,values=new FormData(form);
    if(await mutate('orderOffsiteReceive',{orderId,version,returnId,qty:Number(values.get('qty')),warehouse:values.get('warehouse'),proofRef:values.get('proofRef'),proofLine:values.get('proofLine'),businessDate:values.get('businessDate'),receivedConfirmed:true})){form.reset();setConfirmed(false);}
   }}>
    <label className="wh-field"><span>{t('返仓件数')}</span><input required type="number" min="1" max={info.available} step="1" name="qty" defaultValue={info.available}/></label>
    <label className="wh-field"><span>{t('收货仓库')}</span><input required maxLength={160} name="warehouse"/></label>
    <label className="wh-field"><span>{t('返仓日期')}</span><input required type="date" name="businessDate" min={date} max={today} defaultValue={today}/></label>
    <label className="wh-field"><span>{t('验收单号 / 凭证引用')}</span><input required maxLength={160} name="proofRef"/></label>
    <label className="wh-field"><span>{t('凭证行号（默认 1）')}</span><input name="proofLine" type="number" min="1" step="1" max="1000000000" defaultValue="1" required/></label>
    <label className="wh-check"><input required type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>{t('仓库已实际收货并验收合格')}</label>
    <button className="btn" disabled={busy||!confirmed}>{t('确认余货返仓')}</button>
   </form>
  </details>}
 </>;
}
