"use client";

import {useRef,useState} from "react";
import {validProof} from "../lib/field-kpi-score.mjs";
import {useWholesaleLanguage} from "./wholesale-language";
import "./field-kpi-payments.css";

// The selected employee and all stores are scoped by the KPI endpoint.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string,any>;
type Props = {beforeSwitch:()=>boolean;data:Row;save:(payload:Row)=>Promise<boolean>;busy:boolean};
const pageSize = 12;

function useLabels(){
  const {language,money,fmt}=useWholesaleLanguage();
  const tr=(zh:string,id:string)=>language==="id"?id:zh;
  return {tr,fmt,amount:(value:number|null)=>value==null?"—":money(value),
    statuses:new Map([
      ["",tr("待填","Belum diisi")],["pending",tr("待审","Menunggu verifikasi")],
      ["approved",tr("已核实","Disetujui")],["rejected",tr("已退回","Dikembalikan")]
    ])};
}

type EditorProps = Props & {store:Row;index:number;end:string;invalid:boolean;close:()=>void};

function Entry({data,save,busy,store,index,end,invalid,close}:EditorProps){
  const {tr,amount}=useLabels();
  const report=store.periods[index], receipt=store.receipts[index];
  const [value,setValue]=useState(String(report.amount??""));
  const [proof,setProof]=useState(report.proof||"");
  const [note,setNote]=useState(report.note||"");
  const [reason,setReason]=useState("");
  const started=data.today>=data.month+(index===0?"-01":"-16");
  const canZero=data.today>=end;
  const numeric=Number(value);
  const error=!/^\d+$/.test(value)||!Number.isSafeInteger(numeric)?tr("请输入整笔印尼盾金额","Isi nominal dalam rupiah bulat"):
    !numeric&&!canZero?tr("最早可在 "+end+" 确认未付","Konfirmasi belum bayar mulai "+end):
    !numeric&&proof.trim()?tr("未付款请清空凭证","Kosongkan bukti jika belum bayar"):
    numeric&&!validProof(proof)?tr("请提供 HTTPS 转账凭证链接","Masukkan tautan HTTPS bukti transfer"):"";
  const canCopy=receipt!=null&&Number.isSafeInteger(receipt)&&(receipt>0||(receipt===0&&canZero));
  const base={period:index+1,version:report.version};
  async function review(decision:string){
    if(await save({...base,action:"review",kind:"payment",key:store.id,decision,reason:reason.trim()}))close();
  }
  return <div className="kp-entry">
    {invalid&&<p className="kp-warning">{tr("请核查客户档案，补齐联系人并确保门店名称和编号唯一。","Periksa kontak pelanggan serta keunikan nama dan kode toko.")}</p>}
    {report.review==="rejected"&&<p className="kp-warning">{tr("退回原因","Alasan pengembalian")} · {report.reason}</p>}
    <div className="kp-actions">
      <span>{tr("订单净回款（按核销日，仅供核对）","Penerimaan bersih (tanggal alokasi, untuk referensi)")} <strong>{amount(receipt)}</strong></span>
      {data.canEdit&&started&&canCopy&&<button type="button" className="btn" disabled={busy} onClick={()=>setValue(String(receipt))}>{tr("引用金额","Gunakan nominal")}</button>}
    </div>
    {!started?<p>{tr("本期尚未开始","Periode ini belum dimulai")}</p>:data.canEdit?
      <form onSubmit={async e=>{
        e.preventDefault();
        if(!busy&&!error&&await save({...base,action:"payment",customerId:store.id,amount:numeric,proof:proof.trim(),note:note.trim()}))close();
      }}>
        <label className="wh-field"><span>{tr("当期累计转账","Total transfer periode ini")} · IDR</span>
          <input required inputMode="numeric" disabled={busy} value={value} maxLength={16} onChange={e=>setValue(e.target.value)}/>
        </label>
        <label className="wh-field"><span>{tr("凭证或凭证文件夹","Bukti atau folder bukti")}</span>
          <input type="url" required={numeric>0} disabled={busy} value={proof} onChange={e=>setProof(e.target.value)} placeholder="https://" maxLength={2000}/>
        </label>
        <label className="wh-field wh-wide"><span>{tr("跟进记录","Catatan tindak lanjut")}</span>
          <input disabled={busy} value={note} maxLength={500} onChange={e=>setNote(e.target.value)}/>
        </label>
        <small className="wh-wide">{tr("多笔合计，附齐凭证。未付款请在 "+end+" 或之后填 0，凭证留空。提交仅用于 KPI，修改后需重新审核。","Jumlahkan semua transfer dan lampirkan seluruh bukti. Jika belum bayar, isi 0 tanpa bukti mulai "+end+". Hanya untuk KPI. Perubahan perlu diverifikasi ulang.")}</small>
        <div className="kp-actions wh-wide">
          <button className="btn primary" disabled={busy||!!error}>{tr("提交核实","Kirim untuk verifikasi")}</button>
          {value!==""&&error?<span className="kp-warning" role="status">{error}</span>:value!==""&&<strong>{amount(numeric)}</strong>}
        </div>
      </form>:<>
      <div className="kp-actions">
        {validProof(report.proof)&&<a href={report.proof.trim()} target="_blank" rel="noopener noreferrer">{tr("查看转账凭证","Lihat bukti transfer")} ↗</a>}
        {report.note&&<span>{tr("跟进记录","Catatan tindak lanjut")} · {report.note}</span>}
      </div>
      {data.canReview&&report.review==="pending"&&<>
        <label className="wh-field"><span>{tr("审核备注（退回时必填）","Catatan verifikasi (wajib untuk pengembalian)")}</span>
          <input value={reason} disabled={busy} maxLength={500} onChange={e=>setReason(e.target.value)}/>
        </label>
        <div className="kp-actions">
          <button type="button" className="btn primary" disabled={busy||invalid||!!error} onClick={()=>void review("approved")}>{tr("核实通过","Setujui")}</button>
          <button type="button" className="btn danger" disabled={busy||reason.trim().length<2} onClick={()=>void review("rejected")}>{tr("退回修改","Kembalikan")}</button>
          {error&&<span className="kp-warning">{error}</span>}
        </div>
      </>}
    </>}
  </div>;
}

export default function KpiPayments(props:Props){
  return <Payments key={JSON.stringify([props.data.month,props.data.salesUserId])} {...props}/>;
}

function Payments(props:Props){
  const {data,busy}=props;
  const {tr,amount,fmt,statuses}=useLabels();
  const [index,setIndex]=useState(0);
  const [query,setQuery]=useState("");
  const [filter,setFilter]=useState("all");
  const [page,setPage]=useState(1);
  const [selected,setSelected]=useState("");
  const top=useRef<HTMLDivElement>(null);
  const last=Math.min(30,new Date(Date.UTC(Number(data.month.slice(0,4)),Number(data.month.slice(5)),0)).getUTCDate());
  const titles=[tr("1–15 日","Tgl 1–15"),tr("16–"+last+" 日","Tgl 16–"+last),tr("全月去重","Toko unik per bulan")];
  const invalid=new Set<string>(data.score.invalidStores);
  const mismatch=(s:Row)=>s.receipts[index]!=null&&s.periods[index].amount!=null&&s.periods[index].amount!==s.receipts[index];
  const hits=data.stores.filter((s:Row)=>[s.name,s.code,s.contact].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const matches=(s:Row,key:string)=>key==="all"||(key==="check"?invalid.has(s.id)||mismatch(s):key===s.periods[index].review);
  const rows=hits.filter((s:Row)=>matches(s,filter));
  const pages=Math.max(1,Math.ceil(rows.length/pageSize)),current=Math.min(page,pages);
  function reset(next=1){setSelected("");setPage(next);}
  function leaveStore(){return !selected||props.beforeSwitch();}
  function turn(next:number){if(!leaveStore())return;reset(next);top.current?.scrollIntoView({block:"start"});}
  return <section className="kpi-pay">
    {data.canEdit&&!data.rosterVersion&&<small>{tr("首次填报将固定本月门店名册。如有误，请管理员先调整。","Laporan pertama menetapkan daftar toko bulan ini. Hubungi admin jika daftar perlu diperbaiki.")}</small>}
    <div className="kp-periods">
      {data.score.periods.map((p:Row,i:number)=>{
        const body=<>
          <span>{titles[i]}</span>
          <strong>{p.rate==null?tr("待补齐","Belum lengkap"):fmt(Math.round(p.rate*10000)/100)+"%"}</strong>
          <small>{tr("已付","Bayar")} {p.paid}/{p.stores} · {tr("未付","Belum bayar")} {p.unpaid} · {tr("待核","Perlu dicek")} {p.missing}</small>
          <small>{tr("已核金额","Total sah")} {amount(p.total)} · {tr("每家已付均额","Rerata per pembayar")} {amount(p.average==null?null:Math.round(p.average))}</small>
        </>;
        return i===2?<div key={i}>{body}</div>:<button type="button" key={i} disabled={busy} aria-pressed={index===i} onClick={()=>{if(i!==index&&leaveStore()){setIndex(i);reset();}}}>{body}</button>;
      })}
    </div>
    <small>{tr("选择上方时段核对各店。两期付款门店占比取平均，31 日不计。月汇总同店只算一次。","Pilih periode untuk memeriksa toko. KPI memakai rata-rata kedua persentase, tanpa tanggal 31. Rekap bulanan menghitung setiap toko satu kali.")}</small>
    <div className="kp-filter" ref={top}>
      <strong>{titles[index]}</strong>
      <input type="search" disabled={busy} aria-label={tr("搜索门店","Cari toko")} placeholder={tr("门店、编号或联系人","Nama toko, kode, atau kontak")} value={query} onChange={e=>{if(!leaveStore())return;setQuery(e.target.value);reset();}}/>
      <select disabled={busy} aria-label={tr("核实状态","Status verifikasi")} value={filter} onChange={e=>{if(!leaveStore())return;setFilter(e.target.value);reset();}}>
        {Array.from(new Map([["all",tr("全部","Semua")],...statuses,["check",tr("档案或金额异常","Cek data atau selisih")]])).map(([k,label])=><option key={k} value={k}>{label} · {hits.filter((s:Row)=>matches(s,k)).length}</option>)}
      </select>
    </div>
    <div>
      {!rows.length&&<p className="wh-empty">{!data.stores.length?tr("本月暂无门店，请先核对客户归属。","Belum ada toko. Periksa penanggung jawab pelanggan."):tr("当前筛选下没有门店。","Tidak ada toko sesuai filter.")}</p>}
      {rows.slice((current-1)*pageSize,current*pageSize).map((s:Row)=>{
        const report=s.periods[index],active=selected===s.id;
        return <div className="kp-store" key={s.id}>
          <button type="button" aria-expanded={active} disabled={busy} onClick={()=>{if(leaveStore())setSelected(active?"":s.id);}}>
            <span><strong>{s.name||"—"}</strong><small>{s.code} · {s.contact||"—"}</small></span>
            <span>{amount(report.amount)}{invalid.has(s.id)&&<small className="kp-warning">{tr("核对档案","Cek data toko")}</small>}{mismatch(s)&&<small className="kp-warning">{tr("与核销金额不同","Selisih nominal")}</small>}</span>
            <span className="kp-status" data-review={report.review}>{statuses.get(report.review)}</span><span aria-hidden="true">{active?"−":"+"}</span>
          </button>
          {active&&<Entry key={JSON.stringify([s.id,index,report.version])} {...props} index={index} end={data.month+"-"+(index===0?15:last)} store={s} invalid={invalid.has(s.id)} close={()=>setSelected("")}/>}
        </div>;
      })}
    </div>
    {pages>1&&<div className="kp-actions kp-pages">
      <button className="btn" type="button" disabled={busy||current===1} onClick={()=>turn(current-1)}>{tr("上一页","Sebelumnya")}</button>
      <span>{current} / {pages}</span>
      <button className="btn" type="button" disabled={busy||current===pages} onClick={()=>turn(current+1)}>{tr("下一页","Berikutnya")}</button>
    </div>}
  </section>;
}
