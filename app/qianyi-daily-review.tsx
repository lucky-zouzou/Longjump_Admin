'use client';
import {useState} from 'react';
type Totals={qty:number;amount:number|null};
type Diff={oldId:string;oldQty:number;newQty:number;reversed:boolean;rows:{shopId:string|null;sku:string;currency:string;before:Totals;after:Totals}[]};
type Shop={id:string;name:string};
type Batch={business_date:string;site:string;channel:string;status:string;import_id:string};
type Candidate={date:string;site:string;channel:string;fingerprint:string};
type Proposal=Candidate&{token:string;difference:Diff};
type Review=Batch&{id:string;applicant:string;evidence:string;difference:Diff;decision?:string;new_id?:string};
type Model={canRequest?:boolean;canReview?:boolean;batches?:Batch[];dailyReplacements?:Review[];reviewCandidates?:Candidate[];shops?:Shop[];running?:boolean};
type Act=(p:Record<string,unknown>)=>Promise<boolean>;
function Comparison({diff,shops}:{diff:Diff;shops:Shop[]}){
 return <><p>{diff.reversed?'已冲销':'上版'} {diff.oldQty} 件 → 新版 {diff.newQty} 件 · 原单 {diff.oldId}</p>
 {diff.rows.length?<div className="qy-table"><table><thead><tr><th>店铺</th><th>SKU</th><th>件数</th><th>原币金额</th></tr></thead>
 <tbody>{diff.rows.map((r,i)=><tr key={i}><td>{shops.find(s=>s.id===r.shopId)?.name||r.shopId||'历史团队日报'}</td><td>{r.sku}</td><td>{r.before.qty} → {r.after.qty}</td><td>{r.before.amount??'待核'} → {r.after.amount??'待核'} {r.currency}</td></tr>)}</tbody></table></div>:<p>分店汇总无变化，请核对订单明细或冲销原因。</p>}</>;
}
export default function DailyReview({data,busy,act}:{data:Model;busy:boolean;act:Act}){
 const [proposal,setProposal]=useState<Proposal|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(false),[evidence,setEvidence]=useState('');
 if(!data.canRequest&&!data.canReview)return null;
 const pending=(data.dailyReplacements||[]).filter(r=>r.status==='pending');
 const candidates=(data.batches||[]).filter(b=>b.status==='review'&&b.import_id);
 async function compare(b:Batch){
  setError('');setLoading(true);setEvidence('');setProposal(null);
  try{
   const src=data.reviewCandidates?.find(r=>r.date===b.business_date&&r.site===b.site&&r.channel===b.channel);
   if(!src)throw Error('请管理员重新读取该发货日');
   const res=await fetch('/api/qianyi',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...src,action:'previewDaily'})});
   const value=await res.json();if(!res.ok)throw Error(value.error||'核对失败');
   setProposal({...src,...value});
  }catch(e){setError((e as Error).message);}finally{setLoading(false);}
 }
 const disabled=busy||loading||data.running;
 return <details className="qy-matching"><summary>日报版本替代 · 待财务复核 {pending.length} 笔</summary>
 {data.canRequest&&<div className="qy-actions"><label>发货日 · 待核原单<select disabled={disabled} defaultValue="" onChange={e=>{const b=candidates.find(x=>x.import_id===e.target.value);if(b)void compare(b);else setProposal(null);}}>
 <option value="">选择原单查看分店差异</option>{candidates.map(b=><option key={b.import_id} value={b.import_id}>{b.business_date} · {b.site} {b.channel}</option>)}</select></label></div>}
 {error&&<p role="alert">{error}</p>}
 {proposal&&<div className="qy-config"><Comparison diff={proposal.difference} shops={data.shops||[]}/><label>变更依据<input maxLength={1000} value={evidence} onChange={e=>setEvidence(e.target.value)}/></label>
 <button className="btn primary" disabled={disabled||evidence.trim().length<5} onClick={()=>void act({action:'requestDaily',date:proposal.date,site:proposal.site,channel:proposal.channel,fingerprint:proposal.fingerprint,token:proposal.token,evidence,confirmed:true}).then(ok=>{if(ok)setProposal(null);})}>申请独立复核</button></div>}
 {data.dailyReplacements?.map(r=><details key={r.id}><summary>{r.business_date} · {r.site} {r.channel} · {r.status==='pending'?'待复核':r.status==='approved'?'已替代':'已退回'}</summary>
 <p>{r.applicant} · {r.evidence}</p><Comparison diff={r.difference} shops={data.shops||[]}/>
 {r.decision&&<p>{r.decision} {r.new_id&&' · 新单 '+r.new_id}</p>}
 {r.status==='pending'&&data.canReview&&<form className="qy-config" onSubmit={e=>{e.preventDefault();const evidence=String(new FormData(e.currentTarget).get('evidence')||'');const action=((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value;if(action)void act({action,id:r.id,evidence,confirmed:true});}}>
 <label>独立复核依据<input required name="evidence" minLength={5} maxLength={1000}/></label>
 <button className="btn" disabled={disabled} value="reject">退回</button><button className="btn primary" disabled={disabled} value="approve">确认替代 · 不重复扣库存</button></form>}</details>)}
 </details>;
}
