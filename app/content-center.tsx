"use client";
import SkuLabel from './sku-label';

import {useCallback,useEffect,useRef,useState} from 'react';
import {parseWorkspaceResponse} from '../lib/workspace-response.mjs';
import {useVisibleRefresh} from './workspace-hooks';
import {ContentForm,sourceLabels,type Row} from './content-center-forms';
import {SITE_CURRENCIES} from '../lib/sales-data.mjs';
import {ContentCompass,type CompassSelection} from './content-compass';
import {PlatformReports} from './content-platform-reports';
import {ContentMetricsImport} from './content-metrics-import';
import {ContentMaterials} from './content-materials';
import './content-center.css';

const tabs=['需求与排期','','','效果复盘','复拍与跨站测试','素材收发','数据罗盘'];
const tabOrder=[0,5,3,4,6];
const stamp=(s:string)=>new Date(s).toLocaleString('zh-CN',{hour12:false});
const inputTime=()=>{const n=new Date();return new Date(n.getTime()-n.getTimezoneOffset()*60000).toISOString().slice(0,16);};
function Link({href,children}:{href?:string;children:React.ReactNode}){return href&&/^https:\/\//.test(href)?<a href={href} target="_blank" rel="noreferrer">{children} ↗</a>:null;}
function AttachedReference({script}:{script:Row}){
 const [active,setActive]=useState(false);
 const url='/api/content-center/materials?reference='+encodeURIComponent(script.id);
 return <div><button className="cc-text-action" aria-expanded={active} onClick={()=>setActive(!active)}>{active?'收起参考视频':'▶ 预览参考视频'}</button>
  {active&&<video src={url} controls playsInline preload="metadata" className="cc-reference"/>}
  <a href={url} target="_blank" rel="noreferrer">{script.reference_name} ↗</a></div>;
}
function Empty({children}:{children:React.ReactNode}){return <p className="cc-empty">{children}</p>;}
function number(n:number|null|undefined){return n==null?'待补录':n.toLocaleString('zh-CN');}
function selectedMetric(data:Row,post:Row,script:Row,days:number){
 if(post.original&&days!==1)return data.external.find((m:Row)=>m.content_id===script.source_content_id&&m.days===days);
 return data.metrics.find((m:Row)=>m.post_id===post.id&&m.days===days);
}
function windowStatus(at:string,days:number){
 return Date.now()<Date.parse(at)+days*86400000?'未成熟':'待补录';
}
export default function ContentCenter({initialId='',tasks=[]}:{initialId?:string;tasks?:Row[]}){
 const [focus,setFocus]=useState(initialId);
 const [snapshot,setData]=useState<Row|null>(null),[chosenTab,setTab]=useState<number|null>(initialId?0:null),[filter,setFilter]=useState(''),[site,setSite]=useState(''),[source,setSource]=useState(''),[week,setWeek]=useState('');
 const [form,setForm]=useState<Row|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [compassSelection,setCompassSelection]=useState<CompassSelection>();
 const [materialDirty,setMaterialDirty]=useState(false),[materialRefresh,setMaterialRefresh]=useState(0);
 const formBox=useRef<HTMLDivElement>(null),counter=useRef(0);
 const refresh=useCallback(async()=>{const generation=++counter.current;
  try{const response=await parseWorkspaceResponse(await fetch('/api/content-center',{cache:'no-store'}));if(generation===counter.current){setData(response);setError('');}}
  catch(e){if(generation===counter.current)setError(e instanceof Error?e.message:'加载失败');}
 },[]);
 useEffect(()=>{void refresh();return()=>{counter.current++;};},[refresh]);
 const refreshCurrent=async()=>{
   if(chosenTab===6){setMaterialRefresh(n=>n+1);return;}
   await refresh();
 };
 useVisibleRefresh(refreshCurrent,30000,!form&&!busy);
 useEffect(()=>{if(form)formBox.current?.scrollIntoView({block:'start',behavior:'smooth'});},[form]);
 const scrolled=useRef('');
 useEffect(()=>{
   if(!focus){scrolled.current='';return;}
   if(!snapshot||scrolled.current===focus)return;
   const target=document.querySelector<HTMLElement>('[data-entity-id="'+CSS.escape(focus)+'"]');
   if(target){scrolled.current=focus;target.scrollIntoView({block:'center'});target.focus({preventScroll:true});}
 },[focus,snapshot,chosenTab]);
 const open=(action:string,initial:Row={})=>{setError('');setNotice('');setForm({action,operationId:crypto.randomUUID(),...initial});};
 async function save(value:Row,reference?:File){
   if(busy)return;setBusy(true);setError('');
   try{
     const upload=reference?new FormData():null;
     if(upload&&reference){upload.set('payload',JSON.stringify(value));upload.set('reference',reference);}
     await parseWorkspaceResponse(await fetch('/api/content-center',{method:'POST',headers:upload?undefined:{'Content-Type':'application/json'},body:upload||JSON.stringify(value)}));
     setForm(null);
     if(value.action==='review'){
       setTab(4);setSite(value.site);setFilter('');setSource('');setFocus('');
       setNotice(value.decision==='复拍'?'已保存复盘决定，复拍需求待排期。':value.decision==='跨站测试'?'已保存复盘决定，目标站点可在效果复盘中登记发布。':'已记录暂缓原因和跟进日期。');
     }else setNotice('已保存');
     await refresh();window.dispatchEvent(new Event('workflow-tasks-changed'));
   }catch(e){setError(e instanceof Error?e.message:'保存失败');}finally{setBusy(false);}
 }
 if(!snapshot)return <section className="cc"><h2>TikTok 内容中心</h2><p>{error||'正在读取内容中心…'}</p>{error&&<button className="btn" onClick={()=>void refresh()}>重新加载</button>}</section>;
 const data:Row=snapshot;
 const {actor}=data,manager=['管理员','运营主管'].includes(actor.role),camera=manager||actor.role==='拍摄剪辑',ops=manager||actor.role==='运营';
 const tab=chosenTab??(actor.role==='拍摄剪辑'?5:0);
 const scripts:Row[]=data.scripts,versions:Row[]=data.versions,posts:Row[]=data.posts,reviews:Row[]=data.reviews;
 const skuByCode=new Map<string,Row>(data.skus.map((r:Row)=>[r.sku,r]));
 const byScript=new Map(scripts.map(s=>[s.id,s])),byVersion=new Map(versions.map(v=>[v.id,v]));
 const sFor=(post:Row)=>byScript.get(byVersion.get(post.version_id)!.script_id)!;
 const ownsSite=(s:string)=>data.writeSites.includes(s);
 const name=(id:string)=>data.people.find((u:Row)=>u.id===id)?.name||id;
 const find=(s:Row,extra='')=>(!source||s.source===source)&&(!filter||[s.sku,s.title,s.audience,s.selling_point,s.scene,s.brief,s.colors,s.directions,skuByCode.get(s.sku)?.name,extra].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
 const visibleScripts=scripts.filter(s=>(!site||s.site===site)&&find(s,versions.filter(v=>v.script_id===s.id).map(v=>v.label+' '+v.storyboard).join(' ')));
 const visiblePosts=posts.filter(p=>(!site||site===p.site)&&find(sFor(p),p.account+' '+byVersion.get(p.version_id)?.label));
 const inWeek=(value:string)=>!week||value>=week&&Date.parse(value)<Date.parse(week)+7*86400000;
 const queue=visibleScripts.filter(s=>inWeek(s.shoot_date||s.due)&&(!focus||s.id===focus||versions.some(v=>v.id===focus&&v.script_id===s.id)));
 const newValues={source:'studio',originalCount:1,site:data.writeSites[0]||'',scene:'公司静拍'};
 const canClaim=(s:Row)=>ops&&data.writeSites.some((site:string)=>s.source!=='creator'||s.allowedSites.includes(site));
 const go=(i:number,selection?:CompassSelection)=>{if(form||materialDirty&&i!==tab)return;setCompassSelection(selection);setTab(i);setNotice('');};
 function task(s:Row){
  const product=skuByCode.get(s.sku),accepted=new Set(versions.filter(v=>v.script_id===s.id&&v.status==='已验收').map(v=>v.original_no)).size;
  const tags=(text:string)=>text?text.split(/[、，,\n]+/).map(t=>t.trim()).filter(Boolean).map((t,i)=><span className="cc-task-tag" key={i}>{t}</span>):'未指定';
  return <article className="cc-card cc-task" key={s.id} tabIndex={-1} data-entity-id={s.id}><header className="cc-row"><h4>{s.title}</h4><b className="cc-task-state">{s.status}</b></header>
   <dl>{s.source==='studio'&&<div><dt>拍摄至交付</dt><dd>{s.shoot_date?s.shoot_date+' 至 '+s.delivery_date:'待排期'}</dd></div>}<div><dt>站点</dt><dd>{s.site}</dd></div>
   <div><dt>商品编码</dt><dd><SkuLabel sku={s.sku}/></dd></div><div><dt>商品名称 / 类型</dt><dd>{[product?.name,product?.product_type].filter(Boolean).join(' · ')||'待补充'}</dd></div>
   <div><dt>视频类型</dt><dd>{sourceLabels[s.source]}</dd></div><div><dt>拍摄场景</dt><dd>{s.scene}</dd></div>
   {s.source==='studio'&&<><div><dt>拍摄颜色</dt><dd>{tags(s.colors)}</dd></div><div><dt>原创需求</dt><dd>{s.original_count} 条 · 已验收 {accepted} 条</dd></div>
   <div className="wide"><dt>内容方向</dt><dd>{tags(s.directions)}</dd></div></>}
   {s.selling_point&&<div className="wide"><dt>商品卖点</dt><dd>{s.selling_point}</dd></div>}{s.brief&&<div className="wide"><dt>拍摄要求</dt><dd>{s.brief}</dd></div>}
   {(s.reference_url||s.reference_name)&&<div className="wide"><dt>参考视频</dt><dd>{s.reference_name&&<AttachedReference script={s}/>}{/\.(mp4|webm)(?:[?#]|$)/i.test(s.reference_url)&&<video className="cc-reference" controls playsInline preload="none" src={s.reference_url}/>}<Link href={s.reference_url}>查看参考原视频</Link></dd></div>}</dl>
   <small>{name(s.owner_id)} · 期望交付 {s.due}{s.joint_with?' · 合拍 '+byScript.get(s.joint_with)?.title:''}</small>{actionsFor(s)}
   {s.parent_version_id&&<small>沿用版本 · {byVersion.get(s.parent_version_id)?.label}</small>}
   {s.source==='creator'&&<small>素材使用 · {s.allowedSites.length?s.allowedSites.join('、')+' · 截止 '+s.expires:'仅参考创意'}</small>}
   {versions.filter(v=>v.script_id===s.id).map(v=>asset(v,s))}</article>;
 }
 function actionsFor(s:Row){
  return <div className="cc-actions">{s.source==='studio'&&camera&&['待排期','已排期'].includes(s.status)&&<button className="btn" onClick={()=>open('schedule',{scriptId:s.id,version:s.version,studioUserId:s.studio_user_id||'',shoot:s.shoot_date||'',delivery:s.delivery_date||'',jointWith:s.joint_with||'',context:s.title})}>安排拍摄</button>}
    {(s.source==='studio'&&camera&&s.shoot_date||s.source==='ai'&&ops&&ownsSite(s.site))&&<button className="btn" onClick={()=>open('deliver',{scriptId:s.id,version:s.version,context:s.title,storyboard:s.brief})}>交付新版本</button>}
    {s.source==='creator'&&manager&&<button className="btn" onClick={()=>open('rights',{scriptId:s.id,version:s.version,context:s.title,mode:s.rightsMode,sites:s.allowedSites,end:s.expires,evidence:s.rightsEvidence})}>素材授权</button>}</div>;
 }
 function asset(v:Row,s:Row){
  return <div key={v.id} tabIndex={-1} data-entity-id={v.id} className="cc-version"><div className="cc-row"><strong>{s.original_count>1?'第 '+v.original_no+' 条原创 · ':''}{v.label}</strong><span>{v.status}</span></div><p>{v.storyboard}</p>
   <div className="cc-actions"><Link href={v.master_url}>打开母版／原片</Link><Link href={v.raw_url}>原始镜头</Link><Link href={v.product_ref}>实物参考</Link></div>
   {v.prompt&&<details><summary>AI 提示词</summary><p>{v.prompt}</p></details>}{v.feedback&&<p>验收意见 · {v.feedback}</p>}
   <div className="cc-actions">{v.status==='待验收'&&ops&&ownsSite(s.site)&&['accept','return'].map(action=><button className="btn" key={action} onClick={()=>open(action,{versionId:v.id,version:v.version,context:s.title+' · '+v.label})}>{action==='accept'?'验收通过':'退回修改'}</button>)}
   {v.status==='已验收'&&canClaim(s)&&<button className="btn" onClick={()=>open('claim',{versionId:v.id,site:s.source==='creator'?data.writeSites.find((t:string)=>s.allowedSites.includes(t)):data.writeSites[0],context:s.title+' · '+v.label,traffic:'自然'})}>认领发布</button>}
   {v.status==='已验收'&&ops&&data.writeSites.length>0&&<button className="btn" onClick={()=>open('create',{...newValues,parentId:v.id,sku:s.sku,title:s.title,audience:s.audience,sellingPoint:s.selling_point,brief:v.storyboard,context:'沿用脚本 · '+s.title+' / '+v.label})}>用此脚本创作</button>}</div>
  </div>;
 }
 function metricsFor(p:Row,s:Row){
   const days=p.original?[1,7,30]:[1,7];
   return <div className="cc-windows">{days.map(days=>{
     const m=selectedMetric(data,p,s,days);
     return <div key={days}><strong>{days===1?'24 小时':days+' 天'}{p.original&&days>1?' · 达人模块':''}</strong>
     {m?<><span>播放 {number(m.views)} · 点击 {number(m.clicks)} · 加购 {number(m.cart_adds)} · 订单 {number(m.orders)} · GMV {m.gmv_minor==null?'待补录':m.currency+' '+number(m.gmv_minor/100)}</span><small>前 3 秒留存 {m.retention==null?'待补录':m.retention+'%'} · 取数 {stamp(m.observed_at)}</small>
      {m.note&&<small>{m.note}{m.evidence?' · '+m.evidence:''}</small>}</>:<span>{windowStatus(p.published_at,days)}</span>}</div>;
   })}</div>;
 }
 function postCard(p:Row,analysis=false){
   const s=sFor(p),v=byVersion.get(p.version_id)!,own=ownsSite(p.site);
   let typical='';
   if(analysis&&p.traffic!=='待核实'){const cohort=posts.filter(other=>other.id!==p.id&&other.published_at&&other.site===p.site&&other.account===p.account&&other.traffic===p.traffic)
    .map(other=>selectedMetric(data,other,sFor(other),7)?.views).filter((n):n is number=>typeof n==='number').sort((a,b)=>a-b);
    if(cohort.length){const mid=Math.floor(cohort.length/2);typical='同站同账号同流量类型 · 其他 '+cohort.length+' 条的 7 天播放中位数 '+number(cohort.length%2?cohort[mid]:(cohort[mid-1]+cohort[mid])/2);}}
   return <article className="cc-card" key={p.id}><div className="cc-tagline"><span>{p.site} · @{p.account}</span><span>{p.traffic} · {p.language}</span></div><h4>{s.title} / {v.label}</h4>
    <p><SkuLabel sku={s.sku}/> · {p.changes}</p><p>{name(p.owner_id)} · {p.published_at?'已发布 '+stamp(p.published_at):'计划 '+p.planned}</p>
    <div className="cc-actions"><Link href={p.url}>发布链接</Link><Link href={p.local_url}>本地成片</Link></div>
    {analysis&&<>{metricsFor(p,s)}{typical&&<small>{typical}</small>}</>}
    <div className="cc-actions">{!p.published_at&&own&&(manager||actor.id===p.owner_id)&&<button className="btn" onClick={()=>open('publish',{postId:p.id,version:p.version,publishedAt:inputTime(),context:s.title+' · @'+p.account})}>登记已发布视频</button>}
     {p.published_at&&own&&<button className="btn" onClick={()=>open('observe',{postId:p.id,version:p.version,days:'1',currency:(SITE_CURRENCIES as Row)[p.site],observedAt:inputTime(),context:s.title+' · @'+p.account})}>记录数据</button>}
     {p.published_at&&(camera||own)&&<button className="btn" onClick={()=>open('review',{postId:p.id,scene:'公司静拍',traffic:'自然',context:s.title+' · '+p.site+' · @'+p.account})}>复盘决定</button>}
</div>
   </article>;
 }
 return <section className="cc"><header className="cc-heading"><div><h2>TikTok 内容中心</h2></div>
  <div className="cc-actions"><button className="btn" disabled={busy||!!form} onClick={()=>{if(tab!==6)void refresh();setMaterialRefresh(n=>n+1);}}>刷新</button>{ops&&data.writeSites.length>0&&<button className="btn primary" disabled={!!form||materialDirty} onClick={()=>open('create',newValues)}>＋ 新建需求</button>}</div></header>
  <div className="cc-summary">{[['待排期',scripts.filter(s=>s.status==='待排期').length,0],['待验收版本',versions.filter(v=>v.status==='待验收').length,0],['待发布',posts.filter(p=>!p.published_at).length,3],['已发布',posts.filter(p=>p.published_at).length,3]].map(([l,n,i])=><button key={l} disabled={!!form||materialDirty} onClick={()=>{if(l==='待验收版本'){setWeek('');setFilter('');setSite('');setSource('');}go(Number(i));}}><span>{l}</span><b>{n}</b></button>)}</div>
  {tasks.length>0&&<details className="cc-card"><summary>我的内容待办 · {tasks.length}</summary>{tasks.map(t=><button key={t.entity} className="btn" disabled={!!form||materialDirty} onClick={()=>{setFocus(t.entity);setFilter('');setSite('');setSource('');setWeek('');go(0);}}>{t.title} · {t.detail}</button>)}</details>}
  {focus&&tab===0&&<p>正在查看指定任务 <button className="btn" onClick={()=>setFocus('')}>显示全部需求</button></p>}
  <nav aria-label="内容工作区">{tabOrder.map(i=><button key={i} aria-current={i===tab?'page':undefined} disabled={!!form||materialDirty} onClick={()=>go(i)}>{tabs[i]}</button>)}</nav>
  {notice&&<p role="status">{notice}</p>}{error&&!form&&<p className="cc-error" role="alert">{error}</p>}
  {form&&<div ref={formBox}><ContentForm key={form.operationId} initial={form} data={data} error={error} busy={busy} onClose={()=>{setForm(null);setError('');}} onSave={save}/></div>}
  <fieldset disabled={!!form} className="cc-body">{tab===5?<ContentMaterials data={data} onDirty={setMaterialDirty} refreshKey={materialRefresh}/>:tab===6?<ContentCompass initial={compassSelection} sites={data.sites} reportSites={camera?data.sites:data.writeSites} refreshKey={materialRefresh}/>:<div className="cc-filters">
    <input aria-label="搜索内容" placeholder="搜索 SKU、卖点、脚本或账号" value={filter} onChange={e=>setFilter(e.target.value)}/>
    <select aria-label="筛选站点" value={site} onChange={e=>setSite(e.target.value)}><option value="">全部站点</option>{data.sites.map((s:string)=><option key={s}>{s}</option>)}</select>
    <select aria-label="筛选来源" value={source} onChange={e=>setSource(e.target.value)}><option value="">全部来源</option>{Object.entries(sourceLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
    {tab===0&&<label>排期起始日 <input type="date" aria-label="从此日起七天" value={week} onChange={e=>setWeek(e.target.value)}/></label>}</div>}
  {tab===0&&<><h3>需求与拍摄排期</h3>{!queue.length&&<Empty>当前没有符合条件的需求。运营可从「新建需求」指定包款和必拍镜头。</Empty>}
    <div className="cc-grid">{queue.map(task)}</div></>}
  {tab===3&&<><button className="btn" onClick={()=>go(6)}>查看五站数据罗盘 →</button>{ops&&data.writeSites.length>0&&<ContentMetricsImport openCompass={selection=>go(6,selection)} sites={data.writeSites} posts={posts.filter(p=>p.published_at&&ownsSite(p.site)&&p.url)} refresh={refresh}/>}
    {visiblePosts.some(p=>!p.published_at)&&<section><h3>待登记发布</h3><div className="cc-grid">{visiblePosts.filter(p=>!p.published_at).map(p=>postCard(p))}</div></section>}
    {!ops&&camera&&<PlatformReports key={site} site={site||data.sites[0]} refreshKey={materialRefresh}/>}
    <h3>按脚本对照发布效果</h3>{!visiblePosts.some(p=>p.published_at)&&<Empty>发布后可按脚本对照各站版本，并记录 24 小时和 7 天表现。</Empty>}
    {scripts.map(s=>{const group=visiblePosts.filter(p=>p.published_at&&sFor(p).id===s.id);return group.length?<section key={s.id} className="cc-group"><h4>{s.title} <small><SkuLabel sku={s.sku}/> · {group.length} 条发布</small></h4><div className="cc-grid">{group.map(p=>postCard(p,true))}</div></section>:null;})}</>}
  {tab===4&&<><h3>复盘决定与验证任务</h3>{!reviews.filter(r=>(!site||r.site===site)&&find(sFor(posts.find(p=>p.id===r.post_id)!))).length&&<Empty>暂无复盘决定。可在已发布视频下记录复拍、跨站测试或暂缓的原因。</Empty>}
   {reviews.filter(r=>(!site||r.site===site)&&find(sFor(posts.find(p=>p.id===r.post_id)!))).map(r=>{const original=posts.find(p=>p.id===r.post_id)!,next=posts.filter(p=>p.id===r.next_post_id||sFor(p).id===r.next_script_id),shot=byScript.get(r.next_script_id);
    return <article className="cc-card" key={r.id}><div className="cc-tagline"><span>{r.decision}</span><span>{r.site} · {name(r.owner_id)} · {r.due}</span></div><h4>{sFor(original).title}</h4>
     <p>观察 · {r.finding}</p><p>假设 · {r.hypothesis}</p><p>下一步 · {r.change_note}</p><Link href={original.url}>来源视频</Link>
     {shot&&<div className="cc-actions"><small>复拍需求 · {shot.title} · {shot.status}</small>
       <button className="btn" onClick={()=>{setFocus(shot.id);setWeek('');setFilter('');setSource('');setSite('');go(0);}}>查看复拍需求</button></div>}{next.map(p=><div className="cc-version" key={p.id}><strong>验证进度 · {p.published_at?'已发布':'待发布'}</strong> <Link href={p.url}>验证视频</Link>{p.published_at&&metricsFor(p,sFor(p))}</div>)}</article>;})}</>}
  </fieldset></section>;
}
