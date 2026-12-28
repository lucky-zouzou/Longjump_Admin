"use client";

import {useState} from "react";
import {useWholesaleLanguage} from "./wholesale-language";
import "./field-kpi-roster.css";

// Only the manager's authorized store options are included in this view.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row=Record<string,any>;
type Props={data:Row;save:(entry:Row)=>Promise<boolean>;busy:boolean};
type Store={id:string;code:string;name:string;contact:string;selected:boolean;locked:boolean};
const normalize=(value:string)=>(value??"").trim().normalize("NFKC").toLowerCase().replace(/\s+/g," ");
const pageSize=12;

export default function KpiRoster(props:Props){
  const {data}=props;
  const options:Store[]=data.rosterOptions||[];
  const scope=[data.month,data.salesUserId,data.rosterVersion,options.map(s=>[s.id,s.selected,s.locked])];
  return <RosterForm key={JSON.stringify(scope)} {...props} options={options}/>;
}

function RosterForm({data,save,busy,options}:Props & {options:Store[]}){
  const {language}=useWholesaleLanguage(),tr=(zh:string,id:string)=>language==="id"?id:zh;
  const [selected,setSelected]=useState(()=>new Set(options.filter(s=>s.selected||s.locked).map(s=>s.id)));
  const [query,setQuery]=useState(""),[filter,setFilter]=useState("all"),[page,setPage]=useState(1);
  const [reason,setReason]=useState("");
  const fixed=data.rosterVersion>0;
  const picked=options.filter(s=>selected.has(s.id));
  const duplicates=(field:"name"|"code")=>{
    const seen=new Set<string>(),repeated=new Set<string>();
    for(const store of picked){
      const value=normalize(store[field]);
      if(seen.has(value))repeated.add(value);
      seen.add(value);
    }
    return repeated;
  };
  const names=duplicates("name"),codes=duplicates("code");
  function issue(store:Store){
    if(!normalize(store.contact)||!normalize(store.code)||!normalize(store.name))return tr("档案不完整","Data belum lengkap");
    if(selected.has(store.id)&&(names.has(normalize(store.name))||codes.has(normalize(store.code))))return tr("同名或同编号","Nama atau kode sama");
    return "";
  }
  const invalid=picked.filter(issue).length;
  const search=normalize(query);
  const matches=options.filter(s=>normalize([s.code,s.name,s.contact].join(" ")).includes(search)&&
    (filter==="all"||filter==="selected"&&selected.has(s.id)||filter==="out"&&!selected.has(s.id)||filter==="check"&&issue(s)));
  const pages=Math.max(1,Math.ceil(matches.length/pageSize)),current=Math.min(page,pages);
  const editable=matches.filter(s=>!s.locked);
  const changed=options.some(s=>s.selected!==selected.has(s.id));
  function select(stores:Store[],checked:boolean){
    const next=new Set(selected);
    for(const s of stores)if(!s.locked){if(checked)next.add(s.id);else next.delete(s.id);}
    setSelected(next);
  }
  const ready=!busy&&!!picked.length&&reason.trim().length>=2&&(!fixed||changed);
  return <details className="kpi-roster">
    <summary>{tr("本月考核门店","Daftar toko KPI bulan ini")} · {data.stores.length} · {fixed?tr("已固定","Ditetapkan"):tr("预览","Pratinjau")}</summary>
    <form onSubmit={e=>{
      e.preventDefault();
      if(ready)void save({action:"roster",customerIds:picked.map(s=>s.id),version:data.rosterVersion,reason:reason.trim()});
    }}>
      <p>{tr("未固定时预览该销售名下的启用客户，请先剔除仅陌拜等不考核的门店。首次填报回款时自动固定名册，之后仅管理员可调整。已填报的门店必须保留，调整不会修改客户档案。",
        "Pratinjau mencakup pelanggan aktif milik sales ini. Keluarkan toko yang tidak dinilai, seperti prospek kunjungan awal. Laporan pembayaran pertama menetapkan daftar. Setelah itu hanya admin yang dapat mengubahnya. Toko yang sudah dilaporkan wajib dipertahankan. Data pelanggan tetap sama.")}</p>
      {!options.length?<p>{tr("没有可选门店，请核对客户归属。","Tidak ada toko. Periksa penanggung jawab pelanggan.")}</p>:<>
        <div className="kr-bar">
          <input type="search" disabled={busy} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault();}} aria-label={tr("搜索考核门店","Cari toko KPI")} placeholder={tr("门店、编号或联系人","Nama toko, kode, atau kontak")} value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}}/>
          <select disabled={busy} aria-label={tr("筛选考核门店","Filter toko KPI")} value={filter} onChange={e=>{setFilter(e.target.value);setPage(1);}}>
            <option value="all">{tr("全部","Semua")} · {options.length}</option>
            <option value="selected">{tr("已选","Dipilih")} · {picked.length}</option>
            <option value="out">{tr("未选","Tidak dipilih")} · {options.length-picked.length}</option>
            <option value="check">{tr("档案异常","Periksa data")}</option>
          </select>
        </div>
        <div className="kr-bar">
          <strong>{tr("已选","Dipilih")} {picked.length} / {options.length}</strong>
          <button className="btn" type="button" disabled={busy||!editable.some(s=>!selected.has(s.id))} onClick={()=>select(editable,true)}>{tr("全选筛选结果","Pilih semua hasil")} · {matches.length}</button>
          <button className="btn" type="button" disabled={busy||!editable.some(s=>selected.has(s.id))} onClick={()=>select(editable,false)}>{tr("取消筛选结果勾选","Batal pilih semua hasil")}</button>
        </div>
        {!!invalid&&<p className="kr-warning" role="status">{tr("已选门店中有 "+invalid+" 家档案异常，请先在客户档案补齐资料，区分同名门店并核对编号。","Periksa "+invalid+" toko terpilih. Lengkapi data pelanggan, bedakan nama toko yang sama dan periksa kodenya.")}</p>}
        <div className="kr-list">
          {matches.slice((current-1)*pageSize,current*pageSize).map(s=><label key={s.id}>
            <input type="checkbox" disabled={busy||s.locked} checked={selected.has(s.id)} onChange={e=>select([s],e.target.checked)}/>
            <span><strong>{s.name||"—"}</strong><small>{s.code||"—"} · {s.contact||"—"}</small></span>
            <span>{s.locked&&<small>{tr("已填报","Sudah dilaporkan")}</small>}<small className="kr-warning">{issue(s)}</small></span>
          </label>)}
          {!matches.length&&<p>{tr("没有匹配的门店","Toko tidak ditemukan")}</p>}
        </div>
        {pages>1&&<div className="kr-bar">
          <button className="btn" type="button" disabled={busy||current===1} onClick={()=>setPage(current-1)}>{tr("上一页","Sebelumnya")}</button>
          {current} / {pages}
          <button className="btn" type="button" disabled={busy||current===pages} onClick={()=>setPage(current+1)}>{tr("下一页","Berikutnya")}</button>
        </div>}
        <label className="wh-field"><span>{tr("确认或调整依据（至少 2 字）","Alasan penetapan atau perubahan (minimal 2 karakter)")}</span>
          <input disabled={busy} required minLength={2} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/>
        </label>
        <div className="kr-bar">
          <button className="btn primary" disabled={!ready}>{fixed?tr("保存名册调整","Simpan perubahan"):tr("确认本月名册","Tetapkan daftar")} · {picked.length}</button>
          {!picked.length&&<small className="kr-warning">{tr("请至少选择一家门店","Pilih minimal satu toko")}</small>}
        </div>
      </>}
    </form>
  </details>;
}
