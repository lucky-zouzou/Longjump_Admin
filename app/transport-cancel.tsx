"use client";
import {useState} from 'react';
// Shared transport API payloads contain leg, allocation and packing variants.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row=Record<string,any>;
export default function TransportCancel({leg,act,busy,onClose}:{leg:Row;act:(action:string,payload:Row,success:string,onError?:(message:string)=>void)=>Promise<Row|null>;busy:boolean;onClose:()=>void}){
 const [version]=useState(leg.version),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[error,setError]=useState('');
 const stale=leg.version!==version||leg.stage!=='booking';
 return <form className="transport-editor" onSubmit={async e=>{e.preventDefault();setError('');if(stale)return;const result=await act('cancelTransportLeg',{legId:leg.id,version,reason,unshippedConfirmed:confirmed},'错单已取消，可发数量已释放，库存未改变。',setError);if(result)onClose();}}>
 <h4>取消未发货错单 · {leg.leg_no}</h4>
 <p>{leg.site} · {leg.channel} · {Number(leg.total_qty).toLocaleString()} 件</p>
 <div className="table-wrap"><table><thead><tr><th>SKU</th><th>释放可发数量</th></tr></thead><tbody>{(leg.items||[]).map((i:Row)=><tr key={i.id}><td>{i.sku}</td><td>{i.qty}</td></tr>)}</tbody></table></div>
 <label>取消原因<textarea required minLength={4} maxLength={600} value={reason} onChange={e=>setReason(e.target.value)} disabled={busy}/></label>
 <label style={{display:'flex',gap:8,alignItems:'center'}}><input style={{width:'auto'}} type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy}/>已核实这批货尚未实际发出。取消本目的地错单，保留原始记录。</label>
 {stale&&<p role="alert">单据已更新，请关闭后重新核对。</p>}{error&&<p className="notice error" role="alert">{error}</p>}
 <div className="transport-actions"><button type="button" className="btn" disabled={busy} onClick={onClose}>返回</button><button className="btn danger" disabled={busy||stale||!confirmed||reason.trim().length<4}>{busy?'处理中…':'确认取消，释放可发数量'}</button></div>
 </form>;
}
