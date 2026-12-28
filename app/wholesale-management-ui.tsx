"use client";
import {DocumentReader} from './document-tools';
import {useState,type ReactNode} from 'react';
import {useWholesaleLanguage} from './wholesale-language';
type Row=Record<string,any>;
type Props={data:Row;busy:boolean;mutate:(action:string,payload:Row)=>Promise<boolean>};
const today=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
function Field({label,children}:{label:string;children:ReactNode}){const {t}=useWholesaleLanguage();return <label className="field"><span>{t(label)}</span>{children}</label>;}
export function CustomerMaintenance({data,busy,mutate}:Props){
 const {t}=useWholesaleLanguage(),[selected,setSelected]=useState(''),[draft,setDraft]=useState<Row>({}),[reason,setReason]=useState(''),[owner,setOwner]=useState('');
 const customer=data.customers.find((c:Row)=>c.id===selected);
 return <section className="panel"><h4>{t("客户资料与交接")}</h4><p>{t("修改影响新订单，历史订单保留原资料；交接不改变历史销售贡献。")}</p><Field label="选择客户"><select value={selected} onChange={e=>{const c=data.customers.find((r:Row)=>r.id===e.target.value);setSelected(e.target.value);setDraft(c?{...c,companyShortName:c.company_short_name||'',active:!!c.active}:{});setOwner(c?.sales_user_id||'');setReason('');}}><option value="">{t("选择客户")}</option>{data.customers.map((c:Row)=><option value={c.id} key={c.id}>{c.code} · {c.company_short_name||c.name}</option>)}</select></Field>{customer&&<form className="wh-form" onSubmit={async e=>{e.preventDefault();if(await mutate('customerUpdate',{...draft,customerId:customer.id,version:customer.version,reason}))setReason('');}}><div className="wh-grid">{[['name','客户名称'],['companyShortName','公司简称'],['contact','联系人'],['phone','电话'],['city','城市'],['region','业务区域（选填）'],['address','收货地址'],['note','备注']].map(([key,label])=><Field key={key} label={label}><input required={key!=='note'&&key!=='region'} maxLength={key==='region'?100:undefined} value={draft[key]||''} onChange={e=>setDraft({...draft,[key]:e.target.value})}/></Field>)}<Field label="客户状态"><select value={draft.active?'active':'inactive'} onChange={e=>setDraft({...draft,active:e.target.value==='active'})}><option value="active">{t("启用")}</option><option value="inactive">{t("停用")}</option></select></Field><Field label="修改或交接原因"><input required minLength={4} value={reason} onChange={e=>setReason(e.target.value)}/></Field></div><button className="btn primary" disabled={busy}>{t("保存客户资料")}</button>{data.actor.role==='管理员'&&<div className="wh-grid"><Field label="接手销售"><select value={owner} onChange={e=>setOwner(e.target.value)}>{data.users.filter((u:Row)=>['销售','运营','管理员'].includes(u.role)).map((u:Row)=><option key={u.id} value={u.id}>{u.name}</option>)}</select></Field><button className="btn" type="button" disabled={busy||owner===customer.sales_user_id||reason.length<4} onClick={()=>mutate('customerTransfer',{customerId:customer.id,version:customer.version,salesUserId:owner,reason})}>{t("确认客户交接")}</button></div>}</form>}</section>;
}
export function FinanceCorrection({order,busy,mutate}:{order:Row;busy:boolean;mutate:Props['mutate']}){
 const {t,money}=useWholesaleLanguage(),[entryId,setEntryId]=useState(''),[day,setDay]=useState(today()),[reference,setReference]=useState(''),[note,setNote]=useState('');
 const entries=order.entries.filter((e:Row)=>['receipt','refund'].includes(e.kind)&&!e.groupRefund&&!order.entries.some((r:Row)=>r.reverses_id===e.id));
 return <details className="wh-action-box"><summary>{t("纠正回款或退款记录")}</summary><p>{t("冲正保留原记录；银行收款核销撤销后，金额返回未分配余额。")}</p>{order.entries.some((e:Row)=>e.groupRefund)&&<p>{t('该退款已分摊，请在银行收款与多订单核销中整笔冲正。')}</p>}<form onSubmit={async e=>{e.preventDefault();if(await mutate('financeReverse',{entryId,version:order.version,businessDate:day,reference,note})){setEntryId('');setReference('');setNote('');}}}><div className="wh-grid"><Field label="原始记录"><select required value={entryId} onChange={e=>setEntryId(e.target.value)}><option value="">{t("请选择")}</option>{entries.map((e:Row)=><option key={e.id} value={e.id}>{e.business_date} · {e.reference} · {money(e.amount)}</option>)}</select></Field><Field label="冲正日期"><input required type="date" max={today()} value={day} onChange={e=>setDay(e.target.value)}/></Field><Field label="冲正凭证编号"><input required value={reference} onChange={e=>setReference(e.target.value)}/></Field><Field label="冲正原因"><input required minLength={4} value={note} onChange={e=>setNote(e.target.value)}/></Field></div><button disabled={busy} className="btn danger">{t("确认冲正或撤销核销")}</button></form></details>;
}
function GroupCorrection({data,busy,mutate}:Props){
 const {t,money}=useWholesaleLanguage();
 const [selected,setSelected]=useState('');
 const groups:Row[]=data.refundGroups||[];
 if(!groups.length)return null;
 const group=groups.find(g=>g.reference===selected);
 const parts:Row[]=(group?.parts||[]).map((p:Row)=>{
   const source=p.orderId?data.orders.find((o:Row)=>o.id===p.orderId):data.bankReceipts.find((b:Row)=>b.id===p.receiptId);
   return {...p,version:source?.version,label:source?.order_no||source?.reference};
 });
 return <details className="wh-action-box"><summary>{t('整笔冲正分摊退款')}</summary>
   <Field label="原始记录"><select value={selected} onChange={e=>setSelected(e.target.value)}>
    <option value="">{t('请选择')}</option>{groups.map(g=><option key={g.reference} value={g.reference}>{g.business_date} · {g.reference} · {data.customers.find((c:Row)=>c.id===g.customer_id)?.name} · {money(g.amount)}</option>)}
   </select></Field>
   {group&&<form key={JSON.stringify([selected,parts])} onSubmit={async e=>{
     e.preventDefault();
     const values=new FormData(e.currentTarget);
     if(await mutate('refundGroupReverse',{originalReference:selected,amount:group.amount,customerId:group.customer_id,versions:parts.map(p=>p.version),
       reference:values.get('reference'),businessDate:values.get('businessDate'),note:values.get('note'),confirmed:values.has('confirmed')}))setSelected('');
   }}>
    {parts.map(p=><p key={p.entryId||p.eventId}>{p.label} · {t(p.orderId?'待退款':'未分配余额')} + {money(p.amount)}</p>)}
    <div className="wh-grid">
     <Field label="冲正日期"><input name="businessDate" type="date" min={group.business_date} max={today()} defaultValue={today()} required/></Field>
     <Field label="冲正凭证编号"><input name="reference" maxLength={160} required/></Field>
     <Field label="冲正原因"><input name="note" minLength={4} maxLength={600} required/></Field>
    </div>
    <label className="wh-check"><input type="checkbox" name="confirmed" required/>{t('已核实银行凭证，整笔冲正并保留原退款流水号。')}</label>
    <button className="btn danger" disabled={busy||parts.some(p=>!p.version)}>{t('整笔冲正分摊退款')} · {money(group.amount)}</button>
   </form>}
 </details>;
}
function SplitRefund({data,busy,mutate}:Props){
 const {t,money}=useWholesaleLanguage();
 const [customer,setCustomer]=useState(''),[amounts,setAmounts]=useState<Record<string,string>>({}),[total,setTotal]=useState('');
 const options:Row[]=[
   ...data.orders.filter((o:Row)=>o.refundDue>0).map((o:Row)=>({id:o.id,customer:o.customer_id,version:o.version,kind:'orderId',label:o.order_no,max:o.refundDue})),
   ...(data.bankReceipts||[]).map((b:Row)=>({id:b.id,customer:b.customer_id,version:b.version,kind:'receiptId',label:b.reference,max:b.amount-b.allocated_amount-b.refunded_amount-b.voided_amount})).filter((b:Row)=>b.max>0)
 ];
 const counts=new Map<string,number>();
 for(const o of options)counts.set(o.customer,(counts.get(o.customer)||0)+1);
 const customers=data.customers.filter((c:Row)=>(counts.get(c.id)||0)>1);
 if(!customers.length)return null;
 const rows=options.filter(o=>o.customer===customer);
 const parts=rows.filter(o=>Number(amounts[o.id])>0).map(o=>({[o.kind]:o.id,amount:Number(amounts[o.id]),version:o.version}));
 const sum=parts.reduce((s,r)=>s+r.amount,0);
 return <details className="wh-action-box"><summary>{t('一笔银行退款分摊至多单')}</summary>
  <form onSubmit={async e=>{
   e.preventDefault();
   const form=e.currentTarget,values=new FormData(form);
   if(await mutate('refundAllocate',{customerId:customer,amount:Number(total),parts,reference:values.get('reference'),businessDate:values.get('businessDate'),note:values.get('note'),confirmed:values.has('confirm')})){
    form.reset();setCustomer('');setAmounts({});setTotal('');
   }
  }}>
   <div className="wh-grid">
    <Field label="客户"><select required value={customer} onChange={e=>{setCustomer(e.target.value);setAmounts({});setTotal('')}}><option value="">{t('选择客户')}</option>{customers.map((c:Row)=><option key={c.id} value={c.id}>{c.name} · {c.code}</option>)}</select></Field>
    <Field label="实际退款总额 IDR"><input type="number" required min={1} step={1} value={total} onChange={e=>setTotal(e.target.value)}/></Field>
   </div>
   {customer&&<div key={customer} className="wh-grid">
    <Field label="银行流水号"><input name="reference" maxLength={160} required/></Field>
    <Field label="实际业务日期"><input type="date" name="businessDate" required max={today()} defaultValue={today()}/></Field>
    <Field label="核对说明及账户 / 票据依据"><input name="note" minLength={4} maxLength={600} required/></Field>
    {rows.map(o=><label className="field" key={o.id}><span>{o.label} · {t(o.kind==='orderId'?'待退款':'未分配余额')} {money(o.max)}</span>
     <input type="number" min={0} max={o.max} step={1} value={amounts[o.id]||''} onChange={e=>setAmounts({...amounts,[o.id]:e.target.value})}/></label>)}
    <p aria-live="polite">{t('分摊合计')} {money(sum)} / {money(Number(total))}</p>
    <label className="wh-check" key={JSON.stringify([total,parts])}><input type="checkbox" required name="confirm"/>{t('已核实银行退款及各项分摊')}</label>
    <button className="btn primary" disabled={busy||parts.length<2||parts.length>50||sum!==Number(total)}>{t('登记退款分摊')}</button>
   </div>}
  </form>
 </details>;
}

export function BankReceiptManager({data,busy,mutate}:Props){
 const {t,money}=useWholesaleLanguage(),[form,setForm]=useState({customerId:'',amount:'',reference:'',bankAccount:'',businessDate:today(),note:''}),[selected,setSelected]=useState(()=>typeof window==='undefined'?'':new URLSearchParams(window.location.search).get('receipt')||''),[allocations,setAllocations]=useState<Record<string,string>>({}),[day,setDay]=useState(today()),[note,setNote]=useState(''),[event,setEvent]=useState({kind:'bankReceiptRefund',amount:'',reference:''});
 const bank=(data.bankReceipts||[]).find((b:Row)=>b.id===selected),eligible=bank?data.orders.filter((o:Row)=>o.customer_id===bank.customer_id&&o.outstanding>0&&!['pending','rejected','cancelled'].includes(o.status)):[];
 const remaining=bank?bank.amount-bank.allocated_amount-bank.refunded_amount-bank.voided_amount:0;
 return <section className="panel"><h4>{t("银行收款与多订单核销")}</h4><GroupCorrection data={data} busy={busy} mutate={mutate}/><SplitRefund data={data} busy={busy} mutate={mutate}/><a href={'/?page=finance-workbench&financeTab=feeds&feed=bank'}>{t("导入银行流水")}</a><p>{t("银行流水登记一次，可分配至同一客户的多张订单；未分配余额保留为客户预收。")}</p><details><summary>{t("登记对公收款")}</summary><DocumentReader kind="payment" busy={busy} onApply={v=>{
   if(v.currency!=='IDR'||!v.amount||!Number.isSafeInteger(Number(v.amount))||!v.reference)throw Error(t("请确认实收为整数印尼盾且有银行流水号"));
   setForm({...form,amount:String(Number(v.amount)),reference:v.reference,businessDate:v.businessDate||form.businessDate});
 }}/><form className="wh-form" onSubmit={async e=>{e.preventDefault();if(await mutate('bankReceiptCreate',form))setForm({...form,amount:'',reference:'',note:''});}}><div className="wh-grid"><Field label="客户"><select required value={form.customerId} onChange={e=>setForm({...form,customerId:e.target.value})}><option value="">{t("选择客户")}</option>{data.customers.filter((c:Row)=>c.active).map((c:Row)=><option key={c.id} value={c.id}>{c.name} · {c.code}</option>)}</select></Field>{[['amount','实际到账金额 IDR'],['reference','银行流水号'],['bankAccount','公司收款账户'],['businessDate','实际到账日期'],['note','核对说明']].map(([key,label])=><Field key={key} label={label}><input required type={key==='amount'?'number':key==='businessDate'?'date':'text'} min={key==='amount'?1:undefined} max={key==='businessDate'?today():undefined} value={form[key as keyof typeof form]} onChange={e=>setForm({...form,[key]:e.target.value})}/></Field>)}</div><button disabled={busy} className="btn primary">{t("确认实际到账")}</button></form></details>
 <div className="table-wrap"><table><thead><tr>{['客户','银行流水号','实际到账日期','收款金额','已核销金额','未分配余额','操作'].map(k=><th key={k}>{t(k)}</th>)}</tr></thead><tbody>{(data.bankReceipts||[]).map((b:Row)=><tr key={b.id}><td>{b.customer_name}</td><td>{b.reference}</td><td>{b.business_date}</td><td>{money(b.amount)}</td><td>{money(b.allocated_amount)}</td><td>{money(b.amount-b.allocated_amount-b.refunded_amount-b.voided_amount)}</td><td><button className="btn" onClick={()=>{setSelected(b.id);setAllocations({});setNote('');}}>{t("分配或处理")}</button></td></tr>)}</tbody></table></div>
 {bank&&<div className="wh-action-box"><h5>{bank.reference} · {t("未分配余额")} {money(remaining)}</h5><div className="wh-grid"><Field label="核销或处理日期"><input type="date" required min={bank.business_date} max={today()} value={day} onChange={e=>setDay(e.target.value)}/></Field><Field label="处理说明"><input value={note} onChange={e=>setNote(e.target.value)}/></Field></div><form onSubmit={async e=>{e.preventDefault();const items=eligible.filter((o:Row)=>Number(allocations[o.id])>0).map((o:Row)=>({orderId:o.id,version:o.version,amount:Number(allocations[o.id])}));if(await mutate('bankReceiptAllocate',{receiptId:bank.id,version:bank.version,businessDate:day,note,allocations:items}))setAllocations({});}}><div className="table-wrap"><table><thead><tr><th>{t("订单号")}</th><th>{t("合同待收款")}</th><th>{t("本次核销金额")}</th></tr></thead><tbody>{eligible.map((o:Row)=><tr key={o.id}><td>{o.order_no}</td><td>{money(o.outstanding)}</td><td><input aria-label={t("本次核销金额")} type="number" min="0" max={o.outstanding} value={allocations[o.id]||''} onChange={e=>setAllocations({...allocations,[o.id]:e.target.value})}/></td></tr>)}</tbody></table></div><button className="btn primary" disabled={busy||!eligible.length}>{t("确认分配核销")}</button></form><details><summary>{t("未分配余额退款或冲正")}</summary><form onSubmit={e=>{e.preventDefault();void mutate(event.kind,{receiptId:bank.id,version:bank.version,businessDate:day,note,amount:event.amount,reference:event.reference});}}><div className="wh-grid"><Field label="处理类型"><select value={event.kind} onChange={e=>setEvent({...event,kind:e.target.value})}><option value="bankReceiptRefund">{t("实际退回未分配款")}</option><option value="bankReceiptVoid">{t("冲正错误收款")}</option></select></Field><Field label="金额 IDR"><input required type="number" min="1" max={remaining} value={event.amount} onChange={e=>setEvent({...event,amount:e.target.value})}/></Field><Field label="凭证编号"><input required value={event.reference} onChange={e=>setEvent({...event,reference:e.target.value})}/></Field></div><button className="btn danger" disabled={busy||note.length<4}>{t("确认处理")}</button></form></details></div>}</section>;
}
export function PeriodManager({data,busy,mutate,month}:Props&{month:string}){
 const {t}=useWholesaleLanguage(),[reason,setReason]=useState(''),period=(data.periods||[]).find((p:Row)=>p.month===month),closed=period?.status==='closed';
 return <section className="panel"><h4>{t("财务关账与历史快照")}</h4><p>{month} · {t(closed?'已关账':'未关账')}</p><p>{t("关账冻结该月及以前的业务日期，历史导出使用关账快照；反关账由管理员从最近月份开始。")}</p><Field label="关账或反关账原因"><input value={reason} onChange={e=>setReason(e.target.value)} minLength={4}/></Field><button className="btn" disabled={busy||reason.length<4||month>=today().slice(0,7)||(closed&&data.actor.role!=='管理员')} onClick={()=>mutate(closed?'financePeriodReopen':'financePeriodClose',{month,reason})}>{t(closed?'反关账':'确认关账')}</button></section>;
}
