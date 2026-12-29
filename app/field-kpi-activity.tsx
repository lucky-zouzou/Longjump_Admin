"use client";

import {useState} from "react";
import {validProof} from "../lib/field-kpi-score.mjs";
import {useWholesaleLanguage} from "./wholesale-language";
import "./field-kpi-activity.css";

// Only the selected employee's month is returned by the KPI endpoint.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string,any>;
type Props = {data:Row;save:(payload:Row)=>Promise<boolean>;busy:boolean;
  beforeSwitch:()=>boolean;section:"daily"|"contact"|"lead";openField:()=>void};
type Labels = Record<string,string>;

function useLabels(){
  const {language}=useWholesaleLanguage();
  const tr=(zh:string,id:string)=>language==="id"?id:zh;
  const attendance:Labels={
    present:tr("出勤","Hadir"),permission:tr("事假","Izin"),sick:tr("病假","Sakit"),
    absent:tr("旷工","Alpha"),leave:tr("休假","Cuti"),off:tr("休息日","Libur")
  };
  const reports:Labels={complete:tr("完整","Lengkap"),incomplete:tr("不完整","Tidak lengkap"),missing:tr("未提交","Tidak dikirim")};
  const statuses:Labels={done:tr("已完成","Selesai"),failed:tr("未成功","Tidak berhasil"),planned:tr("已安排","Dijadwalkan"),pending:tr("待处理","Menunggu")};
  const reviews:Labels={"":tr("待填","Belum diisi"),pending:tr("待审","Menunggu verifikasi"),approved:tr("已通过","Disetujui"),rejected:tr("已退回","Dikembalikan")};
  const options=(labels:Labels)=><><option value="">{tr("请选择","Pilih")}</option>{Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</>;
  return {tr,attendance,reports,statuses,reviews,options};
}

function Review({data,busy,save,kind,row}:Props & {kind:"daily"|"lead";row:Row}){
  const {tr}=useLabels();
  const [reason,setReason]=useState("");
  const decide=(decision:string)=>save({action:"review",kind,key:kind==="daily"?row.date:row.key,version:row.version,decision,reason:reason.trim()});
  if(row.review==="rejected")return <p className="ka-warning">{tr("退回原因","Alasan pengembalian")} · {row.reason}</p>;
  if(!data.canReview||row.review!=="pending")return row.reason?<p>{tr("审核备注","Catatan verifikasi")} · {row.reason}</p>:null;
  return <div className="ka-review">
    <label className="wh-field"><span>{tr("审核备注（退回时至少 2 字）","Catatan (minimal 2 karakter untuk pengembalian)")}</span>
      <input disabled={busy} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/>
    </label>
    <div className="ka-bar">
      <button type="button" className="btn primary" disabled={busy} onClick={()=>void decide("approved")}>{tr("核实通过","Setujui")}</button>
      <button type="button" className="btn danger" disabled={busy||reason.trim().length<2} onClick={()=>void decide("rejected")}>{tr("退回修改","Kembalikan")}</button>
    </div>
  </div>;
}

function DailyEntry(props:Props & {day:Row}){
  const {data,day,busy,save,openField}=props;
  const {tr,attendance,reports,reviews,options}=useLabels();
  const [attend,setAttend]=useState(day.leave||day.attendance||"");
  const [report,setReport]=useState(day.report||"");
  const [summary,setSummary]=useState<string>(day.summary||"");
  const [proof,setProof]=useState(day.proof||"");
  const off=attend==="off", invalidProof=!off&&!!proof.trim()&&!validProof(proof);
  return <div className="ka-detail">
    <div className="ka-bar"><strong>{day.date} · WIB</strong><span className="ka-tag" data-review={day.review}>{reviews[day.review]}</span>
      {day.submittedOn&&<small>{tr("提交于","Dikirim")} {day.submittedOn}</small>}
    </div>
    <div className="ka-visits">
      <div className="ka-bar">
        <strong>{tr("有效拜访","Kunjungan valid")} · {day.visits}</strong>
        <small>{off?tr("休息日不计分","Hari libur tidak dihitung"):tr("每日最多计 3 次","Maks. 3 per hari")}</small>
        {day.pending>0&&<span className="ka-warning">{tr("拜访待核","Perlu verifikasi")} · {day.pending}</span>}
        <button className="btn" type="button" disabled={busy} onClick={openField}>{tr("去外勤","Buka kunjungan")} ↗</button>
      </div>
      {day.customers.length>0&&<p>{day.customers.join(" · ")}</p>}
    </div>
    {day.leave&&<small>{tr("已批准假期，出勤状态自动带入","Cuti atau izin disetujui, status terisi otomatis")} · {attendance[day.leave]}</small>}
    {data.canEdit?<form className="ka-grid" onSubmit={e=>{
      e.preventDefault();
      if(busy||invalidProof)return;
      void save({action:"daily",date:day.date,attendance:attend,report:off?"":report,summary:off?"":summary.trim(),proof:off?"":proof.trim(),version:day.version});
    }}>
      <label className="wh-field"><span>{tr("出勤状态","Kehadiran")}</span>
        <select required disabled={busy||!!day.leave} value={attend} onChange={e=>setAttend(e.target.value)}>{options(attendance)}</select>
      </label>
      {!off&&<>
        <label className="wh-field"><span>{tr("日报状态","Laporan harian")}</span>
          <select required disabled={busy} value={report} onChange={e=>setReport(e.target.value)}>{options(reports)}</select>
        </label>
        <label className="wh-field wh-wide"><span>{tr("工作摘要","Ringkasan aktivitas")}{report==="complete"?" *":""}</span>
          <textarea name="summary" disabled={busy} value={summary} onChange={e=>setSummary(e.target.value)} required={report==="complete"} rows={3} maxLength={1000}/>
        </label>
        <label className="wh-field wh-wide"><span>{tr("日报凭证链接（选填）","Tautan bukti (opsional)")}</span>
          <input disabled={busy} type="url" placeholder="https://" maxLength={2000} value={proof} onChange={e=>setProof(e.target.value)}/>
        </label>
        {invalidProof&&<small className="ka-warning wh-wide">{tr("请填写有效的 HTTPS 链接","Gunakan tautan HTTPS yang valid")}</small>}
      </>}
      <small className="wh-wide">{off?tr("休息日免填日报，审核后从工作日中扣除。","Hari libur tanpa laporan dikecualikan dari hari kerja setelah disetujui."):
        day.date<data.today?tr("补录或修改按本次时间记录，不计入当日准时日报。内容未变保留原审核状态。","Laporan susulan atau perubahan dihitung terlambat. Data yang sama tetap berstatus semula."):
        tr("提交时间由系统记录，修改后需重新审核。","Waktu kirim dicatat otomatis. Perubahan perlu diverifikasi ulang.")}</small>
      <button className="btn primary wh-wide" type="submit" disabled={busy||invalidProof}>{off?tr("提交休息日","Kirim hari libur"):tr("提交日报","Kirim laporan")}</button>
    </form>:<>
      <p>{tr("出勤","Kehadiran")} · {attendance[attend]||"—"}{!off&&<> · {tr("日报","Laporan")} · {reports[report]||"—"}</>}</p>
      {day.summary&&<p className="ka-notes">{day.summary}</p>}
      {validProof(day.proof)&&<a href={day.proof} target="_blank" rel="noopener noreferrer">{tr("查看日报凭证","Lihat bukti laporan")} ↗</a>}
    </>}
    <Review {...props} row={day} kind="daily"/>
  </div>;
}

function Daily(props:Props){
  const {data,busy}=props, {tr,reviews}=useLabels();
  const days:Row[]=data.days;
  const available=days.filter(d=>d.date<=data.today);
  const target=data.canReview?"pending":"rejected";
  const queue=available.filter(d=>d.review===target);
  const [chosen,choose]=useState(queue[0]?.date||available[available.length-1]?.date);
  const setChosen=(date:string)=>{if(date!==chosen&&props.beforeSwitch())choose(date);};
  const row=available.find(day=>day.date===chosen);
  const next=queue.find(day=>day.date>chosen)||queue[0];
  const missing=available.filter(d=>!d.review);
  return <div className="ka-split">
    <div className="ka-calendar">
      <div className="ka-bar">
        <button type="button" className="btn" disabled={busy||!missing.length} onClick={()=>setChosen((missing.find(day=>day.date>chosen)||missing[0]).date)}>{tr("待填","Belum diisi")} · {missing.length}</button>
        <button type="button" className="btn" disabled={busy||!next} onClick={()=>setChosen(next.date)}>{reviews[target]} · {queue.length}</button>
        {data.month===data.today.slice(0,7)&&<button className="btn" type="button" disabled={busy} onClick={()=>setChosen(data.today)}>{tr("今天","Hari ini")}</button>}
      </div>
      <div className="ka-dates">
        {tr("一 二 三 四 五 六 日","Sen Sel Rab Kam Jum Sab Min").split(" ").map(day=><small key={day}>{day}</small>)}
        {days.map((d,i)=><button type="button" key={d.date} aria-pressed={chosen===d.date} data-review={d.review}
          disabled={busy||d.date>data.today} onClick={()=>setChosen(d.date)}
          style={i===0?{gridColumnStart:(new Date(d.date).getUTCDay()+6)%7+1}:undefined}
          aria-label={d.date+" · "+(d.date<=data.today?reviews[d.review]:tr("未到","Mendatang"))}>{i+1}</button>)}
      </div>
      <div className="ka-bar">{["pending","approved","rejected"].map(value=><span className="ka-tag" key={value} data-review={value}>{reviews[value]} · {available.filter(d=>d.review===value).length}</span>)}</div>
    </div>
    {row?<DailyEntry {...props} key={JSON.stringify([row.date,row.version,row.leave])} day={row}/>:<p>{tr("本月尚未开始","Bulan ini belum dimulai")}</p>}
  </div>;
}

function Contacts({data,save,busy,beforeSwitch}:Props){
  const {tr,statuses,options}=useLabels();
  const weeks:boolean[]=data.score.weeks;
  const date=(n:number)=>data.month+"-"+String(n).padStart(2,"0");
  const range=(w:number)=>[date(7*w+1),date(Math.min(7*w+7,data.days.length))];
  const [week,setWeek]=useState(data.month===data.today.slice(0,7)?Math.floor((Number(data.today.slice(-2))-1)/7):0);
  const [start,end]=range(week);
  const key=String(week+1);
  const entry:Row=data.contacts.find((row:Row)=>row.key===key)||{version:0};
  const latest=data.today<end?data.today:end;
  return <>
    <p>{tr("每周登记一次代表性联系，完成即达标。优先保留已完成的记录。","Catat satu kontak per minggu. Status Selesai memenuhi target. Pertahankan kontak yang selesai.")}</p>
    <div className="ka-weeks">
      {weeks.map((done,i)=>{
        const [first,last]=range(i);
        const status=data.contacts.find((c:Row)=>c.key===String(i+1))?.status;
        return <button key={first} type="button" className="btn" aria-pressed={i===week} disabled={busy||first>data.today} onClick={()=>{if(i!==week&&beforeSwitch())setWeek(i);}}>
          <strong>{first.slice(-2)}–{last.slice(-2)}</strong>
          <span>{done?tr("✓ 达标","✓ Tercapai"):first>data.today?tr("未到","Mendatang"):statuses[status]||tr("待填","Belum diisi")}</span>
        </button>;
      })}
    </div>
    {latest<start?<p>{tr("本周尚未开始","Minggu ini belum dimulai")}</p>:data.canEdit?
      <form className="ka-grid" key={key+"-"+entry.version} onSubmit={e=>{
        e.preventDefault();
        if(busy)return;
        const fields=Object.fromEntries(new FormData(e.currentTarget));
        void save({...fields,action:"contact",key,version:entry.version});
      }}>
        <label className="wh-field"><span>{tr("联系日期","Tanggal kontak")}</span>
          <input type="date" disabled={busy} required name="date" min={start} max={latest} defaultValue={entry.date||latest}/>
        </label>
        <label className="wh-field"><span>{tr("客户名称","Nama pelanggan")}</span>
          <input disabled={busy} required name="name" maxLength={160} defaultValue={entry.name}/>
        </label>
        <label className="wh-field"><span>{tr("联系渠道","Media kontak")}</span>
          <input disabled={busy} required name="channel" placeholder="WhatsApp" maxLength={160} defaultValue={entry.channel}/>
        </label>
        <label className="wh-field"><span>{tr("联系状态","Status kontak")}</span>
          <select disabled={busy} required name="status" defaultValue={entry.status||""}>{options(statuses)}</select>
        </label>
        <label className="wh-field wh-wide"><span>{tr("沟通结果与后续行动（选填）","Hasil dan tindak lanjut (opsional)")}</span>
          <textarea disabled={busy} name="result" defaultValue={entry.result} rows={3} maxLength={1000}/>
        </label>
        <button className="btn primary wh-wide" type="submit" disabled={busy}>{tr("保存本周联系","Simpan kontak mingguan")}</button>
      </form>:entry.version?<div className="ka-detail">
        <strong>{entry.date} · {entry.name}</strong>
        <p>{entry.channel} · {statuses[entry.status]}</p>
        <p className="ka-notes">{entry.result}</p>
      </div>:<p>{tr("本周尚未登记联系","Belum ada kontak minggu ini")}</p>}
  </>;
}

function Leads(props:Props){
  const {data,busy,save}=props,{tr,reviews}=useLabels();
  const rows:Row[]=data.leads;
  const [key,setKey]=useState(data.canEdit?"":rows.find(row=>row.review==="pending")?.key||rows[0]?.key);
  const [added,setAdded]=useState(0);
  const row:Row=rows.find(item=>item.key===key)||{key:"",version:0};
  const last=data.days[data.days.length-1].date;
  const maxDate=last<data.today?last:data.today;
  return <>
    <div className="ka-bar">
      <strong>{tr("有效潜客","Prospek valid")} · {data.score.leadCount} / 8</strong>
      <span>{tr("联系方式去重，主管通过后计分。","Kontak unik dihitung setelah verifikasi atasan.")}</span>
      {data.canEdit&&<button className="btn" type="button" disabled={busy||data.today<data.month+"-01"} onClick={()=>{if(key&&props.beforeSwitch())setKey("");}}>{tr("＋ 新增潜客","＋ Tambah prospek")}</button>}
    </div>
    <div className="ka-split">
      <div className="ka-leads">
        {!rows.length&&<p>{tr("暂无潜客记录","Belum ada prospek")}</p>}
        {rows.map(item=><button type="button" key={item.key} disabled={busy} onClick={()=>{if(key!==item.key&&props.beforeSwitch())setKey(item.key);}} aria-pressed={item.key===key}>
          <span><strong>{item.name}</strong><small>{item.date} · {item.contact}</small></span>
          <span className="ka-tag" data-review={item.review}>{reviews[item.review]}</span>
        </button>)}
      </div>
      {data.today>=data.month+"-01"&&(row.key||data.canEdit)&&<div className="ka-detail" key={JSON.stringify([row.key,row.version,added])}>
        <div className="ka-bar"><strong>{row.key?row.name:tr("新增潜客","Tambah prospek")}</strong>
          {row.key&&<span className="ka-tag" data-review={row.review}>{reviews[row.review]}</span>}
        </div>
        {data.canEdit?<form className="ka-grid" onSubmit={async e=>{
          e.preventDefault();
          if(busy)return;
          const fields=Object.fromEntries(new FormData(e.currentTarget));
          if(await save({...fields,action:"lead",key:row.key,version:row.version})&&!row.key)setAdded(n=>n+1);
        }}>
          <label className="wh-field"><span>{tr("首次接洽日期","Tanggal kontak awal")}</span>
            <input type="date" name="date" disabled={busy} required min={data.month+"-01"} max={maxDate} defaultValue={row.date||maxDate}/>
          </label>
          <label className="wh-field"><span>{tr("潜客姓名","Nama calon pelanggan")}</span>
            <input required name="name" disabled={busy} defaultValue={row.name} maxLength={160}/>
          </label>
          <label className="wh-field wh-wide"><span>{tr("联系方式","Kontak unik")}</span>
            <input required name="contact" disabled={busy} defaultValue={row.contact} maxLength={160}/>
          </label>
          <label className="wh-field wh-wide"><span>{tr("客户需求","Kebutuhan")}</span>
            <textarea rows={2} required name="need" disabled={busy} defaultValue={row.need} maxLength={1000}/>
          </label>
          <label className="wh-field wh-wide"><span>{tr("后续跟进（选填）","Tindak lanjut (opsional)")}</span>
            <textarea rows={2} name="next" disabled={busy} defaultValue={row.next} maxLength={1000}/>
          </label>
          <button className="btn primary wh-wide" type="submit" disabled={busy}>{row.key?tr("修改并重新送审","Ubah dan kirim ulang"):tr("提交潜客审核","Kirim prospek untuk verifikasi")}</button>
        </form>:<>
          <p>{row.date} · {row.contact}</p>
          <p className="ka-notes">{tr("需求","Kebutuhan")} · {row.need}</p>
          {row.next&&<p className="ka-notes">{tr("跟进","Tindak lanjut")} · {row.next}</p>}
        </>}
        <Review {...props} kind="lead" row={row}/>
      </div>}
    </div>
  </>;
}

export default function KpiActivity(props:Props){
  const {section,data}=props;
  return <div className="kpi-activity" key={JSON.stringify([section,data.month,data.salesUserId])}>
    {section==="daily"?<Daily {...props}/>:section==="contact"?<Contacts {...props}/>:<Leads {...props}/>}
  </div>;
}
