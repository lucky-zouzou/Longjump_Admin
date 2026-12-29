"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {useWholesaleLanguage} from "./wholesale-language";
import {useDirtyGuard} from "./workspace-hooks";
import KpiActivity from "./field-kpi-activity";
import KpiRoster from "./field-kpi-roster";
import KpiPayments from "./field-kpi-payments";
import "./field-kpi.css";

// The API projects one authorized employee-month plus the manager's compact roster.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row=Record<string,any>;
type Section="daily"|"contact"|"lead"|"payment";
type Props={initialSalesUserId?:string;month:string;setMonth:(month:string)=>void;openField:()=>void};
const endpoint="/api/field-sales/kpi";
const currentMonth=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,7);
async function request(url:string,options:RequestInit={}){
  const res=await fetch(url,{cache:"no-store",signal:AbortSignal.timeout(20000),...options});
  const row=await res.json();
  if(!res.ok)throw Error(row.error||"读取失败 / Gagal memuat");
  return row;
}

export default function FieldKpi({initialSalesUserId="",month,setMonth,openField}:Props){
  const {language,stamp}=useWholesaleLanguage();
  const tr=(zh:string,id:string)=>language==="id"?id:zh;
  const [data,setData]=useState<Row|null>(null),[busy,setBusy]=useState(false);
  const [notice,setNotice]=useState(""),[error,setError]=useState("");
  const [section,setSection]=useState<Section>("daily");
  const [dirty,setDirty]=useState(false);
  const leave=useDirtyGuard(dirty||busy);
  const retry=useRef<{body:string;operationId:string}|null>(null);
  const detail=useRef<HTMLDivElement>(null);
  const loading=useRef(false);
  const load=useCallback((id:string)=>{
    const query=new URLSearchParams({month,salesUserId:id});
    return request(endpoint+"?"+query);
  },[month]);
  const refresh=useCallback(async(id="")=>{
    if(loading.current)return;
    loading.current=true;setBusy(true);setError("");setNotice("");
    try{setData(await load(id));setDirty(false);}
    catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{loading.current=false;setBusy(false);}
  },[load]);
  useEffect(()=>{
    let active=true;
    void load(initialSalesUserId).then(fresh=>{
      if(!active)return;
      setData(fresh);
      if(initialSalesUserId&&!fresh.closed){
        const actionable=(row:Row)=>row.review===(fresh.admin?"pending":"rejected");
        if(fresh.days.some(actionable))setSection("daily");
        else if(fresh.leads.some(actionable))setSection("lead");
        else if(fresh.stores.some((store:Row)=>store.periods.some(actionable)))setSection("payment");
      }
    }).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[load,initialSalesUserId]);

  async function save(payload:Row){
    if(!data||loading.current)return false;
    setError("");setNotice("");loading.current=true;setBusy(true);
    const entry={...payload,month,salesUserId:data.salesUserId};
    const body=JSON.stringify(entry);
    if(retry.current?.body!==body)retry.current={body,operationId:crypto.randomUUID()};
    let written=false;
    try{
      const response=await request(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...entry,operationId:retry.current.operationId})});
      written=true;
      if(!response.unchanged)window.dispatchEvent(new Event("workflow-tasks-changed"));
      setData(await load(data.salesUserId));setDirty(false);
      retry.current=null;
      setNotice(response.unchanged?tr("内容未变，保留原提交时间和审核状态。","Data tidak berubah. Waktu kirim dan status verifikasi tetap sama."):
        tr("已保存，绩效已更新","Tersimpan, KPI diperbarui"));
      return true;
    }catch(e){
      setError(written?tr("记录已保存，回读失败，请刷新核对。","Tersimpan. Muat ulang untuk memeriksa data."):
        e instanceof Error?e.message:String(e));
      return false;
    }finally{loading.current=false;setBusy(false);}
  }
  const score=data?.score;
  const person=data?.team.find((r:Row)=>r.id===data.salesUserId);
  const fixed=(n:number)=>n.toLocaleString(language==="id"?"id-ID":"zh-CN",{minimumFractionDigits:2,maximumFractionDigits:2});
  const beforeSwitch=()=>{
    if(!leave())return false;
    setDirty(false);setError("");setNotice("");
    return true;
  };
  const changeSection=(next:Section,scroll=false)=>{
    if(next!==section){
      if(!beforeSwitch())return;
      setSection(next);
    }
    if(scroll)detail.current?.scrollIntoView({block:"start"});
  };
  const labels:Record<Section,string>={
    daily:tr("拜访与日报","Kunjungan & laporan"),contact:tr("每周联系","Kontak mingguan"),
    lead:tr("新增潜客","Prospek baru"),payment:tr("门店回款","Pembayaran toko")
  };
  const alerts=<div className="fk-alerts" aria-live="polite">
    {error?<div role="alert">{error}</div>:busy?<span>{tr("正在同步…","Memuat…")}</span>:notice&&<span>{notice}</span>}
  </div>;
  const head=<div className="fk-row">
    <h3>{tr("线下销售绩效","KPI sales offline")}</h3>
    <div className="fk-filters">
      <input aria-label={tr("考核月份","Bulan KPI")} type="month" min="2000-01" max={currentMonth()} value={month} disabled={busy}
        onChange={e=>{if(e.target.value&&e.target.value<=currentMonth())setMonth(e.target.value);}}/>
      {data?.admin&&<select aria-label={tr("销售人员","Sales")} value={data.salesUserId} disabled={busy}
        onChange={e=>{if(leave())void refresh(e.target.value);}}>
        {data.team.map((u:Row)=><option key={u.id} value={u.id}>{u.name} · {u.total!=null?fixed(u.total):u.pending?tr("待审","Menunggu")+" "+u.pending:tr("待评","Belum dinilai")}</option>)}
      </select>}
      <button type="button" className="btn" disabled={busy} onClick={()=>{if(leave())void refresh(data?.salesUserId);}}>{tr("刷新","Muat ulang")}</button>
    </div>
  </div>;
  if(!data||!person)return <section className="field-kpi">{head}{alerts}{!data&&!error&&<p role="status">{tr("正在读取销售绩效…","Memuat KPI sales…")}</p>}{data&&!person&&<p>{tr("暂无印尼销售账号","Belum ada akun sales Indonesia")}</p>}</section>;

  const [half1,half2]=score.periods;
  const gradeLabel=score.grade==="A"?tr("优秀","Istimewa"):score.grade==="B"?tr("良好","Baik"):tr("需改进","Perlu perbaikan");
  const missing=data.days.filter((d:Row)=>!d.review&&d.date<=data.today).length;
  const metrics:[string,Section,string][]=[
    [tr("有效拜访","Kunjungan valid"),"daily",score.visits+" / "+score.workdays*3],
    [tr("出勤与按时日报","Hadir & tepat waktu"),"daily",tr("出勤 "+score.present+" · 按时 "+score.onTime,"Hadir "+score.present+" · Tepat "+score.onTime)],
    [labels.contact,"contact",score.weeks.filter(Boolean).length+" / "+score.weeks.length+tr(" 周"," minggu")],
    [labels.lead,"lead",score.leadCount+" / 8"],
    [tr("付款门店占比","Rasio toko bayar"),"payment",half1.paid+" / "+half1.stores+"  ·  "+half2.paid+" / "+half2.stores]
  ];
  return <section className="field-kpi">
    {head}
    {data.admin&&data.team.length>1&&<details className="fk-team">
      <summary>{tr("团队月度概览","Ringkasan tim")} · {tr("已归档","Diarsipkan")} {data.team.filter((u:Row)=>u.total!=null).length} / {data.team.length}</summary>
      <div>{data.team.map((u:Row)=><button key={u.id} type="button" aria-pressed={u.id===person.id} disabled={busy}
        onClick={()=>{if(u.id!==person.id&&leave())void refresh(u.id);}}>
        <strong>{u.name}</strong>
        <span>{u.total!=null?fixed(u.total)+" · "+u.grade:tr("待审 "+u.pending+" · 退回 "+u.rejected,"Menunggu "+u.pending+" · Dikembalikan "+u.rejected)}</span>
      </button>)}</div>
    </details>}
    <div className="fk-summary">
      <div className="fk-total">
        <div>{person.name} · {month} · WIB</div>
        <strong>{score.total==null?tr("待评","Belum dinilai"):fixed(score.total)+" · "+score.grade+" "+gradeLabel}</strong>
        {data.closed?<span>{tr("已归档","Diarsipkan")} · {stamp(data.closedAt)}</span>:
          <span>{score.total!=null?tr("资料已齐，待管理员归档","Data lengkap, menunggu arsip"):tr("各项显示本月进度，核实后评定","Progres bulanan, nilai setelah verifikasi")}</span>}
      </div>
      <div className="fk-status">
        <strong>{data.closed?tr("月度结果已锁定","Hasil bulanan dikunci"):tr("进度与待办","Progres & tugas")}</strong>
        <div>{tr("截至","Per")} {data.today} · {tr(data.closed?"本月工作日":"暂计工作日","Hari kerja bulan ini")} {score.workdays} · {tr("待审","Menunggu")} {person.pending} · {tr("退回","Dikembalikan")} {person.rejected}</div>
        {!data.closed&&<div className="fk-links">
          <button disabled={busy} onClick={()=>changeSection("daily",true)}>{tr("截至今日待填日报","Laporan belum diisi")} {missing}</button>
          {data.pendingVisits>0&&<button disabled={busy} onClick={openField}>{tr("外勤待核","Verifikasi kunjungan")} {data.pendingVisits} ↗</button>}
          {score.missingLeads>0&&<button disabled={busy} onClick={()=>changeSection("lead",true)}>{tr("潜客待审","Verifikasi prospek")} {score.missingLeads}</button>}
          <button disabled={busy} onClick={()=>changeSection("payment",true)}>{!half1.stores?tr("需关联客户档案","Hubungkan data toko"):
            tr("两期回款待完善","Pembayaran belum lengkap")+" "+half1.missing+" / "+half2.missing}</button>
        </div>}
      </div>
    </div>
    <div className="fk-metrics">
      {score.metrics.map((metric:Row,i:number)=><button key={metric.key} type="button" disabled={busy} onClick={()=>changeSection(metrics[i][1],true)}>
        <span>{metrics[i][0]}</span>
        <b>{metric.rate==null?"—":fixed(100*metric.rate)+"%"}</b>
        <small>{metrics[i][2]}</small>
        <progress max={1} value={metric.rate??0} aria-label={metrics[i][0]}/>
        <small>{tr("加权分","Poin")} {metric.points==null?"—":fixed(metric.points)} / {+metric.weight.toFixed(2)}</small>
      </button>)}
    </div>
    <details className="fk-rules">
      <summary>{tr("计分规则与归档","Aturan & arsip")}</summary>
      <p>{tr("每月按雅加达日期统计，日历天数扣除休息日。有效拜访同客同日去重，每个工作日最多计 3 次。出勤率与当日完整日报占比各占一半。补交按系统实际提交时间记录。","WIB, hari kalender dikurangi libur. Satu pelanggan sekali per hari, maksimal tiga kunjungan per hari kerja. Nilai laporan adalah rata-rata kehadiran dan laporan lengkap tepat hari, sesuai waktu kirim sistem.")}</p>
      <p>{tr("每月从 1 日起每 7 天一周，月底不足 7 天也算一周。每周至少联系 1 位客户。每月目标 8 名去重且审核通过的潜客。付款取 1–15 日与 16–30 日两期付款门店比例的平均值，2 月截至月底，31 日不计回款。","Minggu dihitung per tujuh hari sejak tanggal 1, termasuk sisa hari. Minimal satu kontak tiap minggu, delapan prospek unik disetujui per bulan. Rata-rata rasio toko pembayar tanggal 1–15 dan 16–30, Februari hingga akhir bulan, tanpa tanggal 31.")}</p>
      <p>{tr("单项封顶 100 分。全月日报和两期门店回款核实、待审潜客和异常拜访处理后，总分四舍五入至两位小数。A ≥ 95，B ≥ 85 且低于 95，其余为 C。","Maksimal 100 per indikator. Lengkapi verifikasi harian, prospek, kunjungan dan pembayaran kedua periode. Total dibulatkan dua desimal. A ≥ 95, B ≥ 85 dan di bawah 95, lainnya C.")}</p>
      {data.admin&&!data.closed&&<form key={data.salesUserId+":"+data.weightVersion} onSubmit={e=>{
        e.preventDefault();void save({action:"weight",paymentWeight:Number(new FormData(e.currentTarget).get("weight")),version:data.weightVersion});
      }}><label>{tr("该销售本月付款权重","Bobot pembayaran bulan ini")} <input type="number" required name="weight" min={0} max={100} step={1} defaultValue={data.paymentWeight}/> %</label>
        <button className="btn" disabled={busy}>{tr("更新权重","Simpan bobot")}</button><small>{tr("其余权重按 30%、25%、20%、25% 分配。","Sisa bobot dibagi 30%, 25%, 20%, 25%.")}</small></form>}
      {data.admin&&data.closed&&<form onSubmit={e=>{
        e.preventDefault();void save({action:"reopen",version:data.resultVersion,reason:new FormData(e.currentTarget).get("reason")});
      }}><input name="reason" required minLength={2} maxLength={500} placeholder={tr("填写重新打开原因","Alasan membuka kembali")} aria-label={tr("重新打开原因","Alasan membuka kembali")}/><button className="btn" disabled={busy}>{tr("重新打开本月考核","Buka kembali KPI")}</button></form>}
    </details>
    {data.canReview&&score.total!=null&&month<data.today.slice(0,7)&&<div className="fk-row">
      <span>{tr("请核对五项得分和门店名册，归档后本月结果将锁定。","Periksa kelima nilai dan daftar toko. Pengarsipan mengunci hasil bulan ini.")}</span>
      <button className="btn primary" disabled={busy} onClick={()=>{if(window.confirm(tr("确认归档 "+person.name+" "+month+" 的绩效？","Arsipkan KPI "+person.name+" "+month+"?")))void save({action:"close",version:data.resultVersion,revision:data.revision,score});}}>{tr("确认归档","Arsipkan KPI")}</button>
    </div>}
    <div ref={detail} className="fk-detail" onChangeCapture={e=>{
      const target=e.target as HTMLElement;
      if(target.closest(".kpi-roster")&&target.matches("select,input[type=search]"))return;
      if(target.closest("form,.ka-review,.kp-store"))setDirty(true);
    }}>
      <nav aria-label={tr("绩效明细","Rincian KPI")}>
        {(Object.keys(labels) as Section[]).map(key=><button key={key} type="button" aria-pressed={key===section} disabled={busy} onClick={()=>changeSection(key)}>{labels[key]}</button>)}
      </nav>
      {alerts}
      {section==="payment"&&data.canReview&&<KpiRoster data={data} save={save} busy={busy}/>}
      {section==="payment"?<KpiPayments beforeSwitch={beforeSwitch} key={data.salesUserId} data={data} save={save} busy={busy}/>:
        <KpiActivity beforeSwitch={beforeSwitch} key={data.salesUserId+section} data={data} save={save} busy={busy} section={section} openField={openField}/>}
    </div>
  </section>;
}
