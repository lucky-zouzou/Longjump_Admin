"use client";
import {workspaceResourceUrl} from '../lib/operator-workspace-client.mjs';
import {useState} from 'react';
type Row=Record<string,any>;
type Props={initialCustomerId?:string;data:Row;order?:Row;busy:boolean;mutate:(a:string,p:Row)=>Promise<boolean>;l:(zh:string,id:string)=>string};
const money=(n:number)=>new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'}).format((n||0)/100);
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
function AllocationAmount({o,balance,busy,l,current}:{o:Row;balance:number;busy:boolean;l:Props['l'];current:boolean}){
 const {contractOutstandingMinor:due,signedOutstandingMinor:signed,unsignedMinor}=o.financial;
 const field='allocation:'+o.id;
 const partial=unsignedMinor>0&&o.fulfillment.received>0&&signed!=null&&o.settlement_mode!=='consignment';
 function suggest(e:React.MouseEvent<HTMLButtonElement>){
  const form=e.currentTarget.form;
  if(!form)return;
  const input=form.elements.namedItem(field) as HTMLInputElement;
  let available=balance;
  for(const [key,value] of new FormData(form)){
   if(key.startsWith('allocation:')&&key!==field&&Number(value)>0)available-=Math.round(Number(value)*100);
  }
  if(available>0)input.value=(Math.min(available,due,signed)/100).toFixed(2);
  else input.value='';
  input.focus();
 }
 return <div className="domestic-allocation">
  <label className="domestic-field">{current&&l('本单 · ','Pesanan ini · ')}{o.order_no} · {l('最多','Maks.')} {money(Math.min(due,balance))}
   <input aria-label={o.order_no+' '+l('本次核销金额','jumlah alokasi')} name={field} type="number" min="0" step="0.01" max={Math.min(due,balance)/100}/>
  </label>
  {partial&&<>
   <small>{l('已签收待核销参考','Sisa nilai diterima untuk alokasi')} {money(signed)} · {l('未签收货值','Nilai belum diterima')} {money(unsignedMinor)}</small>
   {signed>0&&<button type="button" className="btn" disabled={busy} onClick={suggest}>{l('按签收参考额填入（限可用余额）','Isi sesuai penerimaan, maks. saldo tersedia')}</button>}
  </>}
 </div>;
}
function showFinanceProof(){
 const panel=document.querySelector<HTMLDetailsElement>('#domestic-evidence');
 const purpose=panel?.querySelector<HTMLSelectElement>('select[name="purpose"]');
 if(panel&&purpose){
  panel.open=true;
  purpose.value='finance';
  purpose.focus({preventScroll:true});
  panel.scrollIntoView({block:'start'});
 }
}
export default function DomesticBank({data,order,busy,mutate,l,initialCustomerId}:Props){
 const [customer,setCustomer]=useState(order?.customer_id||data.customers.find((c:Row)=>c.id===initialCustomerId)?.id||data.customers[0]?.id||'');
 const customerId=order?.customer_id||customer,orders:Row[]=data.orders.filter((o:Row)=>o.customer_id===customerId),banks:Row[]=(data.bank?.receipts||[]).filter((b:Row)=>b.customer_id===customerId);
 const eligibleOrders=orders.filter(o=>o.status==='approved'&&!o.cancelPending&&o.financial.contractOutstandingMinor>0).sort((a,b)=>Number(b.id===order?.id)-Number(a.id===order?.id));
 const writable=data.actor.role==='财务',files=orders.flatMap(o=>o.files.filter((f:Row)=>f.purpose==='finance').map((f:Row)=>({...f,orderNo:o.order_no}))),submissions=orders.flatMap(o=>o.paymentSubmissions.filter((s:Row)=>s.status==='pending'&&s.actor_id!==data.actor.id).map((s:Row)=>({...s,orderNo:o.order_no})));
 const submit=(action:string,extra:Row={})=>async(e:React.FormEvent<HTMLFormElement>)=>{e.preventDefault();const form=e.currentTarget,v=Object.fromEntries(new FormData(form));const allocations=orders.filter(o=>Number(v['allocation:'+o.id])>0).map(o=>({orderId:o.id,version:o.version,amount:v['allocation:'+o.id]}));if(await mutate(action,{...v,...extra,customerId,actualConfirmed:v.actualConfirmed==='on',...(action==='bankAllocate'?{allocations}:{})}))form.reset();};
 const dateField=<label className="domestic-field">{l('本次实际处理日期','Tanggal aktual')}<input type="date" name="businessDate" required max={today()} defaultValue={today()}/></label>;
 const reason=<label className="domestic-field">{l('核对依据与说明','Dasar & catatan')}<textarea name="reason" required maxLength={600}/></label>;
 const proof=<><label className="domestic-field">{l('公司银行凭证','Bukti bank perusahaan')}<select name="proofId" required><option value="">{l('请选择已上传的银行凭证','Pilih bukti')}</option>{files.map(f=><option key={f.id} value={f.id}>{f.orderNo} · {f.name}</option>)}</select></label>{!files.length&&<p className="domestic-notice">{l('请先打开该客户任一订单，在「上传及查看业务凭证」上传银行或对账凭证。','Unggah bukti bank pada pesanan pelanggan terlebih dahulu.')}</p>}<label className="domestic-check"><input name="actualConfirmed" type="checkbox" required/>{l('已核对公司银行实际流水；本操作只登记，不发起转账','Transaksi bank aktual telah diperiksa; pencatatan ini tidak mentransfer uang')}</label></>;
 const pendingSelect=<label className="domestic-field">{l('关联客户付款凭证','Hubungkan bukti pelanggan')}<select name="submissionId"><option value="">{l('无客户凭证，按银行流水登记','Tanpa bukti pelanggan')}</option>{submissions.map(s=><option key={s.id} value={s.id}>{s.orderNo} · {s.claimed_date} · {money(s.amount_minor)}{s.duplicateOrders?.length?' · 疑似重复':''}</option>)}</select></label>;
 return <section className="domestic-bank domestic-panel"><div className="domestic-section-title"><div><h3>{l('客户收款与订单核销','Penerimaan & alokasi pelanggan')}</h3><p>{l('到账只记一次。多付、预付先留客户余额，再按同一客户订单分配；核销不再增加现金收入。','Catat penerimaan sekali. Simpan saldo pelanggan lalu alokasikan ke pesanan; alokasi bukan penerimaan baru.')}</p></div></div>
 {writable&&order&&<p>
  {l('已有银行到账，展开对应流水，选择「分配给订单」。新到账请先上传凭证，再登记完整金额。','Untuk dana yang sudah tercatat, buka transaksi dan pilih Alokasikan ke pesanan. Untuk dana baru, unggah bukti lalu catat jumlah penuh.')}
  {' '}<button type="button" className="btn" disabled={busy} onClick={showFinanceProof}>{l('上传银行凭证','Unggah bukti bank')}</button>
 </p>}
 {!order&&<label className="domestic-field">{l('查看客户','Pelanggan')}<select value={customer} onChange={e=>setCustomer(e.target.value)}>{data.customers.map((c:Row)=><option key={c.id} value={c.id}>{c.company_short_name} · {c.code}</option>)}</select></label>}
 <div className="domestic-funds-summary"><span>{l('银行到账（已扣冲销）','Penerimaan setelah koreksi')} <strong>{money(banks.reduce((n,b)=>n+b.amount_minor-b.voidedMinor,0))}</strong></span><span>{l('已分配到订单','Dialokasikan')} <strong>{money(banks.reduce((n,b)=>n+b.allocatedMinor,0))}</strong></span><span>{l('客户未分配余额','Saldo belum dialokasikan')} <strong>{money(banks.reduce((n,b)=>n+b.unallocatedMinor,0))}</strong></span><span>{l('实际净退款','Pengembalian bersih')} <strong>{money(banks.reduce((n,b)=>n+b.refundsMinor,0))}</strong></span></div>
 {writable&&customerId&&<details className="domestic-bank-create"><summary>{l('＋ 登记完整银行到账（允许超过单张合同）','＋ Catat penerimaan bank penuh')}</summary><form className="domestic-form" onSubmit={submit('bankReceiptCreate')}><div className="domestic-grid"><label className="domestic-field">{l('银行实际到账金额（人民币）','Jumlah diterima (CNY)')}<input type="number" name="amount" min="0.01" step="0.01" required/></label>{dateField}<label className="domestic-field">{l('银行流水号','Referensi bank')}<input name="bankReference" required maxLength={160}/></label><label className="domestic-field">{l('公司收款账户','Rekening perusahaan')}<input name="bankAccount" required maxLength={160}/></label>{pendingSelect}</div>{proof}{reason}<button className="btn primary" disabled={busy||!files.length}>{l('登记到账，保留客户余额','Catat penerimaan')}</button></form></details>}
 {!banks.length&&<p>{l('当前客户尚无独立银行收款记录。历史直接核销仍保留在原订单，不需重复登记。','Belum ada penerimaan terpisah. Catatan lama tetap tersimpan pada pesanan; jangan catat ulang.')}</p>}
 {banks.map(b=><details className="domestic-bank-receipt" key={b.id}><summary>{b.business_date} · {b.bank_reference} · {money(b.amount_minor)} <span>{b.voidedMinor?l('已冲销','Dibatalkan'):l('未分配','Belum dialokasikan')+' '+money(b.unallocatedMinor)}</span></summary><p>{b.bank_account} · {b.reason} · <a href={workspaceResourceUrl(`/api/domestic-distribution?fileId=${encodeURIComponent(b.proof_id)}`)} target="_blank" rel="noreferrer">{l('银行凭证 ↗','Bukti bank ↗')}</a></p>
 <div className="domestic-table"><table><thead><tr><th>{l('处理日期','Tanggal')}</th><th>{l('类型 / 订单','Jenis / pesanan')}</th><th>{l('金额','Jumlah')}</th><th>{l('依据','Dasar')}</th></tr></thead><tbody>{[...b.allocations,...b.events].sort((a:Row,c:Row)=>a.business_date.localeCompare(c.business_date)).map((e:Row)=><tr key={e.id}><td>{e.business_date}</td><td>{({receipt:'分配核销',receipt_reverse:'解除分配（未退款）',refund:'实际退款',refund_reverse:'退款记账更正',void:'到账记账冲销'} as Row)[e.kind]}<small>{e.order_no}</small></td><td>{money(e.amount_minor)}</td><td>{e.reason}</td></tr>)}</tbody></table></div>
 {writable&&!b.voidedMinor&&<div className="domestic-bank-tools">
 {b.unallocatedMinor>0&&<details><summary>{l('分配给订单','Alokasikan ke pesanan')}</summary><form className="domestic-form" onSubmit={submit('bankAllocate',{receiptId:b.id,version:b.version})}><p>{l('输入本次分配金额；寄售只可核销已确认售出。取消中的订单先完成审核。','Masukkan alokasi; konsinyasi harus memiliki penjualan terverifikasi.')}</p><div className="domestic-grid">{eligibleOrders.map(o=><AllocationAmount key={o.id+'-'+o.version+'-'+b.version} o={o} current={o.id===order?.id} balance={b.unallocatedMinor} busy={busy} l={l}/>)}</div>{!eligibleOrders.length&&<p className="domestic-notice">{l('暂无可核销订单。款项继续保留在客户余额；合同批准或寄售售出确认后，再来分配。','Belum ada pesanan yang dapat dialokasikan. Saldo tetap tersimpan sampai kontrak disetujui atau penjualan konsinyasi dikonfirmasi.')}</p>}{dateField}{reason}<button className="btn primary" disabled={busy||!eligibleOrders.length}>{l('确认分配核销','Konfirmasi alokasi')}</button></form></details>}
 {b.allocations.some((e:Row)=>e.kind==='receipt'&&!b.allocations.some((r:Row)=>r.related_id===e.id))&&<details><summary>{l('解除错误／取消订单的分配','Batalkan alokasi')}</summary><form className="domestic-form" onSubmit={submit('bankUnallocate',{receiptId:b.id,version:b.version})}><label className="domestic-field">{l('原分配','Alokasi asal')}<select name="entryId" required><option value="">—</option>{b.allocations.filter((e:Row)=>e.kind==='receipt'&&!b.allocations.some((r:Row)=>r.related_id===e.id)).map((e:Row)=><option value={e.id} key={e.id}>{e.order_no} · {money(e.amount_minor)}</option>)}</select></label><p>{l('解除后款项回到客户余额；不会退款。原订单应收及放货条件重新核对。','Saldo kembali ke pelanggan; tidak mengembalikan uang. Izin kirim harus diperiksa lagi.')}</p>{dateField}{reason}<button className="btn" disabled={busy}>{l('确认解除分配','Batalkan alokasi')}</button></form></details>}
 {submissions.length>0&&<details><summary>{l('关联其他待核凭证（不重复记款）','Hubungkan bukti lain')}</summary><form className="domestic-form" onSubmit={submit('bankProofLink',{receiptId:b.id,version:b.version})}>{pendingSelect}{reason}<button className="btn" disabled={busy}>{l('核对为同一笔收款','Hubungkan penerimaan yang sama')}</button></form></details>}
 {(b.unallocatedMinor>0||b.events.some((e:Row)=>e.kind==='refund'&&!b.events.some((r:Row)=>r.related_id===e.id)))&&<details><summary>{l('退款与到账纠错','Pengembalian & koreksi')}</summary>{(['bankRefund','bankRefundReverse','bankVoid'] as const).filter(action=>action==='bankRefund'?b.unallocatedMinor>0:action==='bankRefundReverse'?b.events.some((e:Row)=>e.kind==='refund'&&!b.events.some((r:Row)=>r.related_id===e.id)):b.unallocatedMinor===b.amount_minor).map(action=><details key={action}><summary>{{bankRefund:'登记已发生的余额退款',bankRefundReverse:'冲销错误退款记录',bankVoid:'冲销错误到账记录'}[action]}</summary><form className="domestic-form" onSubmit={submit(action,{receiptId:b.id,version:b.version})}>{action==='bankRefund'&&<label className="domestic-field">退款金额（CNY）<input name="amount" type="number" min="0.01" step="0.01" max={b.unallocatedMinor/100} required/></label>}{action==='bankRefundReverse'&&<label className="domestic-field">原退款<select name="entryId" required><option value="">—</option>{b.events.filter((e:Row)=>e.kind==='refund'&&!b.events.some((r:Row)=>r.related_id===e.id)).map((e:Row)=><option key={e.id} value={e.id}>{e.reference} · {money(e.amount_minor)}</option>)}</select></label>}{dateField}<label className="domestic-field">银行退款／更正参考号<input name="bankReference" maxLength={160} required/></label>{proof}{reason}<button className="btn" disabled={busy}>保存财务记录</button></form></details>)}</details>}
 </div>}</details>)}
 </section>;
}
