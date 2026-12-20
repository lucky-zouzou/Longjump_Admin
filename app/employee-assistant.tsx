"use client";
import {useCallback,useEffect,useRef,useState} from 'react';
import './employee-assistant.css';
import WorkspaceIcon from './workspace-icons';
import {encouragementFor,guideQuestion} from '../lib/employee-voice.mjs';
import {assistantName,wakeQuestion} from '../lib/employee-wake.mjs';

type Entry={id:string;title:string};
type Topic={scope:'internal'|'public';key:string;title:string};
type Mode='auto'|'internal'|'public';
type Home={briefing?:{title:string;preview:string}|null;connection?:{provider:string;model:string;label:string;region:string;configured:boolean};edition?:string;revision?:string;role:string;intro:string;dailyGuide?:string;suggestions?:Entry[];guides:Entry[];recent:Topic[]};
type Citation={start:number;end:number;url:string;title:string};
type DecisionContext={month:string;channel:string;site:string;metric:string;order:string;selectedSites?:string[];aggregate?:boolean;byPlatform?:boolean;targetRanking?:boolean};
type SalesContext={range:string;sites:string[];channel:string;compare:string;from?:string;to?:string};
type PlanContext={site:string;channel:string;month:string};
type ProductionContext={site:string;channel:string;sku:string};
type BriefItem={title:string;reason:string;owner:string;status:string;next:string;url:string};
type BriefSection={topic:string;title:string;basis:string;total:number|null;note?:string;empty:string;items:BriefItem[];url:string};
type Answer={briefingContext?:string[];briefing?:{sections:BriefSection[];at:string;focus:string};wholesaleSku?:string;salesContext?:SalesContext;learnable?:boolean;personalMatch?:boolean;planContext?:PlanContext;brief?:{period:string;details:string[]};productionContext?:ProductionContext;decisionContext?:DecisionContext;ledger?:{page:string;label:string;view?:string;month?:string;entity?:string}|null;questions?:string[];topic?:Topic;saved?:boolean;verifiedAt?:string;citations?:Citation[];choices?:Entry[];step?:number;answer:string;notice:string;source:string;intent:string;guide:(Entry & {steps:string[];next:string;page:string;view?:string;bahasaSummary?:string})|null};
type Turn={id:string;question:string;reply:Answer;encouragement:string};
type AskOptions={briefingContext?:string[];wholesaleSku?:string;salesContext?:SalesContext;planContext?:PlanContext;productionContext?:ProductionContext;decisionContext?:DecisionContext;previous?:string;previousStep?:number;guideId?:string;mode?:Mode;knowledgeId?:string};
const sources:Record<string,string>={'learned-guide':'学过的问法 · 岗位手册','ledger':'业务台账','conversation':'小品同学','unavailable':'小品同学','knowledge':'公司知识库','openai':'模型匹配 · 岗位手册','qwen':'千问匹配 · 岗位手册','public-data':'公开数据源','public-web':'公开网页检索','public-unavailable':'外部资料查询'};
function currentStep(reply?:Answer){
  if(reply?.intent!=='step'||!reply.guide)return 0;
  return reply.step??reply.guide.steps.indexOf(reply.answer)+1;
}

type Starter={question:string;icon:string;guideId?:string};
function starters(home:Home,page:string) {
  const {role,guides}=home;
  const can=(id:string)=>guides.some(g=>g.id===id);
  const items:Starter[]=[];
  function add(question:string,icon:string,guideId?:string) {
    if(!items.some(q=>q.question===question||guideId&&q.guideId===guideId))items.push({question,icon,guideId});
  }
  const finance=role==='财务'&&can('finance-close');
  const sales=finance||['管理员','运营主管','运营'].includes(role);
  const plan=['管理员','供应链','运营','运营主管'].includes(role);
  const planningPage=['monthly','fulfillment','approval','suggestions','production-tracking','batches'].includes(page);
  const progress=()=>add('本月备货计划到哪一步了？','monthly');
  const yesterday=()=>add('昨天销售怎么样？','sales');
  const balance=()=>add('这个月离目标还差多少？','sales-targets');
  const unpriced=()=>add('有哪些有货但未核价的商品？','wholesale');
  if(page==='wholesale'&&can('id-price-guide')){
    unpriced();
    if(can('id-quote-export'))add('客户报价怎么带上商品主图？',page,'id-quote-export');
    if(can('id-office-return'))add('办公室退货怎么转给另一位客户？',page,'id-office-return');
    add('手机上看不到批发价怎么办？',page,'id-price-guide');
  }
  if(planningPage&&plan)progress();
  if(page==='sales-targets'&&sales)balance();
  if(page==='sales'&&sales)yesterday();
  const financePage=['finance-sales','finance-workbench','cost-profit'].includes(page);
  if((finance&&page==='overview')||(finance||role==='管理员')&&financePage){
    add('本月到账多少？','finance-sales');
    add('下周到期应付有哪些？','cost-profit');
  }
  // Page guides are permission-filtered by the server. Keep diagnostics and daily routines in the library.
  if(page!=='overview')for(const g of home.suggestions||[]){
    if(can(g.id)&&g.id!=='performance-diagnosis'&&g.id!==home.dailyGuide)add(guideQuestion(g.title),page,g.id);
  }
  if(role==='销售'&&can('id-price-guide'))unpriced();
  if(role==='供应链')progress();
  if(sales)yesterday();
  if(can('action-review')&&!items.some(q=>q.guideId==='action-review'))add('今天经营最该盯哪件事？','business-actions');
  if(sales)balance();
  if(sales&&role!=='运营')add('本月哪个站点的销售贡献小，广告投入占比却高？','sales');
  if(items.length<2){
    const first=guides.find(g=>g.id!=='performance-diagnosis'&&g.id!==home.dailyGuide);
    if(first)add(guideQuestion(first.title),'reviews',first.id);
  }
  items.splice(4);
  add('我有哪些待办？','business-actions');
  return items;
}

function followOptions(reply:Answer|undefined,mode:Mode,sku?:string):AskOptions {
  if(mode==='public')return {mode};
  return {mode,briefingContext:reply?.briefingContext,salesContext:reply?.salesContext,planContext:reply?.planContext,decisionContext:reply?.decisionContext,
    productionContext:reply?.productionContext,previous:reply?.guide?.id||(reply?.ledger?.page==='suggestions'?'production-basis':undefined),
    previousStep:currentStep(reply),wholesaleSku:sku&&sku===reply?.wholesaleSku?sku:undefined};
}

function followQuestions(reply:Answer,question:string) {
  const normalize=(q:string)=>q.replace(/[\s，。？！、,.?!]+/gu,'').toLowerCase();
  const periods:Record<string,[string,string]>={'昨天销售总结':['yesterday','昨天呢？'],'近7天销售总结':['last7','近7天呢？'],'今天销售怎么样':['today','今天呢？']};
  return [...new Set((reply.questions||[]).map(q=>{
    // Ask only for the new period so the reader keeps the site and channel of the preceding brief.
    if(!reply.salesContext||!Object.hasOwn(periods,q))return q;
    const [range,follow]=periods[q];
    return range===reply.salesContext.range?'':follow;
  }).filter(q=>q&&normalize(q)!==normalize(question)))];
}

function CitedAnswer({reply}:{reply:Answer}){
  if(reply.brief){
    const [headline,...reasons]=reply.answer.split('\n');
    return <div className="employee-brief">
      <p className="employee-result"><strong>{headline}</strong></p>
      {reasons.map((line,i)=><p key={i}>{line}</p>)}
      <small>{reply.brief.period}</small>
      {!!reply.brief.details.length&&<details><summary>查看明细和计算依据</summary>
        <ul>{reply.brief.details.map((line,i)=><li key={i}>{line}</li>)}</ul>
      </details>}
    </div>;
  }
  const links=reply.citations||[],parts:React.ReactNode[]=[];
  let offset=0;
  for(const [i,c] of [...links].sort((a,b)=>a.start-b.start).entries()){
    if(!/^https:\/\//i.test(c.url))continue;
    const aligned=Number.isInteger(c.start)&&Number.isInteger(c.end)&&c.start>=offset&&c.end>=c.start&&c.end<=reply.answer.length;
    const end=aligned?c.end:reply.answer.length;
    const inline=aligned&&/^\s*\(?\[[^\]]+\]\(https?:\/\//i.test(reply.answer.slice(c.start,c.end));
    parts.push(reply.answer.slice(offset,inline?c.start:end));
    parts.push(<a key={i} target="_blank" rel="noreferrer" href={c.url}>〔{c.title}〕</a>);
    offset=end;
  }
  parts.push(reply.answer.slice(offset));return <p className="employee-answer">{parts}</p>;
}

function GuideFeedback({question,page,reply,guides,busy,openGuide}:{question:string;page:string;reply:Answer;guides:Entry[];busy:boolean;openGuide:(g:Entry)=>void}){
  const [editing,setEditing]=useState(false),[selected,setSelected]=useState('');
  const [saving,setSaving]=useState(false),[known,setKnown]=useState(reply.personalMatch||false),[note,setNote]=useState('');
  async function save(id:string,forget=false){
    if(saving)return;
    setSaving(true);setNote('');
    try{
      const r=await fetch('/api/employee-assistant?feedback=1',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({question,page,guideId:id,forget}),signal:AbortSignal.timeout(10000)});
      const data=await r.json();
      if(!r.ok)throw Error(data.error||'这次没记住，点一下再试试。');
      setKnown(data.remembered);setEditing(false);
      setNote(forget?'已撤回你的选择。':'记住这个问法啦！下次我直接找这条指引。');
      const guide=guides.find(g=>g.id===id);
      if(!forget&&guide&&id!==reply.guide?.id)openGuide(guide);
    }catch(e){setNote(e instanceof Error&&e.name==='Error'?e.message:'刚才没连上，重新点一下吧。');}
    finally{setSaving(false);}
  }
  return <div className="employee-feedback">
    <div className="employee-picks">
      {reply.guide&&!known&&<button disabled={busy||saving} onClick={()=>void save(reply.guide!.id)}>对，就是这条</button>}
      <button disabled={busy||saving} aria-expanded={editing} onClick={()=>{setEditing(!editing);setNote('');}}>{reply.guide?'换条指引':'教小品认这个问法'}</button>
      {known&&<button disabled={busy||saving} onClick={()=>void save('',true)}>撤回我的选择</button>}
    </div>
    {editing&&<div className="employee-feedback-picker"><label>这个问法对应哪条操作？
      <select value={selected} disabled={saving} onChange={e=>setSelected(e.target.value)}><option value="">选择岗位指引</option>
        {guides.map(g=><option key={g.id} value={g.id}>{g.title}</option>)}</select></label>
      <button className="btn" disabled={!selected||saving||busy} onClick={()=>void save(selected)}>记住并查看</button></div>}
    {note&&<small role="status">{note}</small>}
  </div>;
}

function ActionCounts() {
  type Counts={site:string;channel:string;total:number;triggered:number;verifying:number;review:number;updated:string|null};
  const [counts,setCounts]=useState<Counts|null>(null),[state,setState]=useState('idle');
  async function load() {
    setState('loading');
    try {
      const response=await fetch('/api/employee-assistant?actionCounts=1',{cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(!response.ok) throw new Error();
      setCounts(await response.json());setState('ready');
    } catch {setState('error');}
  }
  return <div><button className="btn" disabled={state==='loading'} onClick={()=>void load()}>{state==='loading'?'我数数…':'看看有几条经营行动'}</button>
    {state==='error'&&<p role="alert">这次没读到行动数量，点一下再查查。</p>}
    {state==='ready'&&counts&&<p role="status"><strong>{counts.site} · {counts.channel}</strong><br/>{counts.total
      ? <>已触发 {counts.triggered} 条，待核实 {counts.verifying} 条，待复查 {counts.review} 条。同一条行动可能既已触发，也在等复查。<br/>行动记录最近更新于 {new Date(counts.updated!).toLocaleString('zh-CN')}。</>
      : '这里还没有行动记录。去「每日经营行动单」看看证据更新到哪天了吧。'}</p>}
  </div>;
}

export default function EmployeeAssistant({initialQuestion,page,pageTitle,close,go}:{initialQuestion:string;page:string;pageTitle:string;close:()=>void;go:(page:string, view?:string, month?:string, entity?:string)=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const input=useRef<HTMLTextAreaElement>(null);
  const pending=useRef<AbortController|null>(null);
  const [home,setHome]=useState<Home|null>(null),[turns,setTurns]=useState<Turn[]>([]);
  const [mode,setMode]=useState<Mode>('auto');
  const [linkedSku,setLinkedSku]=useState('');
  const [draft,setDraft]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [homeAttempt,setHomeAttempt]=useState(0);
  const [guideSearch,setGuideSearch]=useState('');
  const transcript=useRef<HTMLDivElement>(null);
  const submit=useCallback(async (question:string,options:AskOptions={})=>{
    if(!question.trim()||pending.current) return;
    const ctl=new AbortController();
    pending.current=ctl;setBusy(true);setError('');
    const addTurn=(reply:Answer)=>{
      setLinkedSku(reply.wholesaleSku||'');
      const variation=Math.random(),id=crypto.randomUUID();
      setTurns(old=>{
        const encouragement=encouragementFor(reply,old.map(t=>t.encouragement).reverse(),variation);
        return [...old.slice(-9),{id,question,reply,encouragement}];
      });
    };
    try {
      const response=await fetch('/api/employee-assistant',{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',
        signal:AbortSignal.any([ctl.signal,AbortSignal.timeout(40000)]),body:JSON.stringify({question,page,...options})});
      if(!response.ok) throw new Error(response.status===401?'登录过期啦，重新登录后咱们接着聊。':'这次没接上。问题帮你留在输入框了，再发一次就好。');
      const reply:Answer=await response.json();
      if(!ctl.signal.aborted){addTurn(reply);setDraft('');
        const topic=reply.topic;
        if(reply.saved&&topic)setHome(h=>h?{...h,recent:[topic,...(h.recent||[]).filter(t=>t.scope!==topic.scope||t.title!==topic.title)].slice(0,10)}:h);
      }
    } catch(e) {
      if(!ctl.signal.aborted){
        const answer=e instanceof Error&&!['TimeoutError','AbortError','TypeError'].includes(e.name)?e.message:'刚才没连上。问题还在输入框里，网络好了再发一次。';
        addTurn({answer,source:'unavailable',intent:'unknown',guide:null,notice:''});
        setDraft(question);
      }
    } finally {if(pending.current===ctl){pending.current=null;setBusy(false);}}
  },[page]);
  useEffect(()=>{
    const node=dialog.current;node?.showModal();
    return ()=>{pending.current?.abort();pending.current=null;node?.close();};
  },[]);
  useEffect(()=>{
    const ctl=new AbortController();
    (async()=>{
      try {
        const r=await fetch('/api/employee-assistant?page='+encodeURIComponent(page),{cache:'no-store',signal:AbortSignal.any([ctl.signal,AbortSignal.timeout(10000)])});
        if(!r.ok) throw new Error();
        const info:Home=await r.json();
        if(!ctl.signal.aborted){setHome(info);if(initialQuestion)void submit(initialQuestion);}
      } catch {if(!ctl.signal.aborted)setError('手册这次没打开。先确认还登录着，然后点「再试一次」。');}
    })();
    return ()=>ctl.abort();
  },[initialQuestion,page,submit,homeAttempt]);
  useEffect(()=>{
    if(!turns.length&&!busy)return;
    const target=busy?transcript.current?.querySelector('.employee-working'):transcript.current?.querySelector('article:last-of-type');
    target?.scrollIntoView({block:'start',behavior:'instant'});
  },[turns,busy]);
  const last=[...turns].reverse().find(t=>t.reply.intent!=='chat'&&t.reply.source!=='unavailable')?.reply;
  const [file,setFile]=useState<File|null>(null),[uploading,setUploading]=useState(false),[receipt,setReceipt]=useState('');
  async function uploadHandbook(){
    if(!file||uploading||home?.role!=='管理员')return;
    setUploading(true);setError('');setReceipt('');
    try {
      if(file.size>256000)throw new Error('这份手册超过了 256 KB，换个小一点的文件吧。');
      const r=await fetch('/api/employee-assistant?handbook=1',{method:'POST',headers:{'Content-Type':'application/json','X-Handbook-Revision':home.revision||''},body:file,signal:AbortSignal.timeout(30000)});
      const result=await r.json();if(!r.ok)throw new Error(result.error||'这份手册没导进去，再检查一下文件吧。');
      setReceipt('新手册收到了！'+result.edition+' 版已生效，里面有 '+result.count+' 项补充指引。');setTurns([]);setLinkedSku('');setFile(null);setHomeAttempt(n=>n+1);
    } catch(e){setError(e instanceof Error?e.message:'手册没导进去，检查一下文件再试吧。');}finally{setUploading(false);}
  }
  function ask() {
    const q=(wakeQuestion(draft)??draft).trim()||(wakeQuestion(draft)===''?'在吗？':'');
    void submit(q,followOptions(last,mode,linkedSku));
  }
  const suggestions=home?starters(home,page):[];
  const query=guideSearch.trim().toLocaleLowerCase();
  const matches=home?.guides.filter(g=>g.title.toLocaleLowerCase().includes(query))||[];
  const openGuide=(g:Entry)=>void submit(guideQuestion(g.title),{guideId:g.id,mode:'internal'});
  const start=({question,guideId}:Starter)=>void submit(question,{guideId,mode:'internal'});
  const follow=(question:string,reply=last)=>void submit(question,followOptions(reply,'internal',reply===last?linkedSku:undefined));

  return <dialog className="employee-dialog" ref={dialog} aria-labelledby="employee-title" onCancel={e=>{e.preventDefault();close();}}>
    <header className="employee-bar">
      <span className="employee-avatar" aria-hidden="true"><i><b/></i></span>
      <div><h2 id="employee-title">{assistantName}</h2><p>按你的权限查台账、找流程</p></div>
      <button className="employee-close" type="button" aria-label="关闭小品同学" onClick={close}><WorkspaceIcon name="close"/></button>
    </header>
    <div className="employee-transcript" ref={transcript}>
      {home && <>
        <div className="employee-hello">
          <p>{home.intro}</p>
          <span className="employee-breeze" aria-hidden="true"><i/><i/><i/></span>
        </div>
        {home.briefing&&<button className="employee-digest-entry" disabled={busy}
          onClick={()=>void submit('我的经营简报',{mode:'internal'})}>
          <WorkspaceIcon name="business-actions"/>
          <span><b>{home.briefing.title}</b><small>{home.briefing.preview}</small></span>
          <WorkspaceIcon name="chevron"/>
        </button>}
        <section className="employee-start">
          <h3>{pageTitle||'常用问题'} · {home.role}</h3>
          <div className="employee-shortcuts">{suggestions.slice(0,2).map(item=><button key={item.question} disabled={busy} onClick={()=>start(item)}>
            <WorkspaceIcon name={item.icon}/><span>{item.question}</span><WorkspaceIcon name="chevron"/>
          </button>)}</div>
          <div className="employee-picks">
            {suggestions.slice(2).map(item=><button key={item.question} disabled={busy} onClick={()=>start(item)}>{item.question}</button>)}
          </div>
        </section>
        <div className="employee-library">
          <details><summary><WorkspaceIcon name="reviews"/>翻翻岗位手册 <small>{home.guides.length}</small><WorkspaceIcon name="chevron"/></summary>
            <div className="employee-library-body">
              <div className="employee-picks">
                <button disabled={busy} onClick={()=>void submit('我刚来，从哪儿上手？',{mode:'internal'})}>我刚来，从哪儿上手？</button>
                {home.dailyGuide&&<button disabled={busy} onClick={()=>void submit('我每天先忙啥？',{guideId:home.dailyGuide,mode:'internal'})}>我每天先忙啥？</button>}
              </div>
              <input type="search" aria-label="搜索岗位指引" placeholder="搜个名字，比如「备货」" value={guideSearch} onChange={e=>setGuideSearch(e.target.value)}/>
              <div className="employee-picks">{matches.map(g=><button key={g.id} disabled={busy} onClick={()=>openGuide(g)}>{g.title}</button>)}</div>
              {!matches.length&&<p role="status">没翻到这个名字。试试短一点的词，比如「日报」。</p>}
            </div>
          </details>
          {!!home.recent?.length&&<details><summary><WorkspaceIcon name="audit"/>最近答过的问题<WorkspaceIcon name="chevron"/></summary>
            <div className="employee-picks">{home.recent.map(t=><button key={t.key} disabled={busy} onClick={()=>void submit(t.title,{mode:t.scope,knowledgeId:t.key})}>{t.title}</button>)}</div>
          </details>}
          {home.role==='管理员'&&<details><summary><WorkspaceIcon name="permissions"/>给小品更新手册<WorkspaceIcon name="chevron"/></summary>
            <div className="employee-library-body"><label>选择员工手册知识包（JSON）<input type="file" accept=".json,application/json" onChange={e=>{setFile(e.target.files?.[0]||null);setReceipt('');}}/></label>
            <button className="btn" disabled={!file||uploading||busy} onClick={()=>void uploadHandbook()}>{uploading?'正在导入…':'导入并启用手册'}</button>{receipt&&<p role="status">{receipt}</p>}</div>
          </details>}
        </div>
      </>}
      {!home&&!error&&<p role="status">我翻翻岗位手册…</p>}
      {turns.map(({id,question,reply,encouragement})=><article key={id} className="employee-turn">
        <h3>{question}</h3>
        <small>{sources[reply.source]||'岗位手册'}{reply.saved?' · 已存入知识库':''}{reply.verifiedAt?' · '+new Date(reply.verifiedAt).toLocaleDateString('zh-CN'):''}</small>
        {reply.notice&&<p className="employee-note">{reply.notice}</p>}
        {reply.guide&&<h4>{reply.guide.title}{reply.intent==='step'&&currentStep(reply)>0&&<small>第 {currentStep(reply)} / {reply.guide.steps.length} 步</small>}{reply.intent==='handoff'&&<small>接下来谁接手</small>}</h4>}
        {reply.guide?.bahasaSummary&&reply.intent==='steps'&&<details lang="id" className="employee-brief" open={!/\p{Script=Han}/u.test(question)}>
          <summary>Bahasa Indonesia</summary><p>{reply.guide.bahasaSummary}</p>
        </details>}
        {reply.briefing?<div className="employee-digest" data-focus={reply.briefing.focus}>
          <small>本次查询于 {new Date(reply.briefing.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})} · 北京时间</small>
          {reply.briefing.sections.map(s=><section key={s.topic}>
            <h4>{s.title}{s.total!==null&&s.total>0&&<strong>{s.total} 项</strong>}
              <a href={s.url} target="_blank" rel="noopener noreferrer">查看来源 ↗</a></h4>
            <small>{s.basis}</small>
            {s.empty&&<p role={s.total===null?'status':undefined}>{s.empty}</p>}
            {s.items.map((r,i)=><div key={i} className="employee-digest-row">
              <b>{r.title}</b><span>{r.status}</span>
              <p>{r.reason}</p>
              <small>跟进人 · {r.owner}</small>
              <a className="employee-link" href={r.url} target="_blank" rel="noopener noreferrer">{r.next} ↗</a>
            </div>)}
            {s.note&&<small>{s.note}</small>}
            {s.total!==null&&s.total>s.items.length&&(reply.briefing!.sections.length>1?
              <button className="employee-link" disabled={busy} onClick={()=>follow('查看'+s.title,reply)}>展开更多 · 已列 {s.items.length} / {s.total} 项</button>:
              <a className="employee-link" href={s.url} target="_blank" rel="noopener noreferrer">已列前 {s.items.length} 项，去台账查其余记录 ↗</a>)}
          </section>)}
        </div>:<CitedAnswer reply={reply}/>}
        {reply.ledger&&<button className="employee-link" onClick={()=>go(reply.ledger!.page,reply.ledger!.view,reply.ledger!.month,reply.ledger!.entity)}>{reply.ledger.label} →</button>}
        {!!reply.questions?.length&&<div className="employee-picks">{followQuestions(reply,question).map(q=><button key={q} disabled={busy} onClick={()=>follow(q,reply)}>{q}</button>)}</div>}
        {!!reply.choices?.length&&<div className="employee-picks">{reply.choices.map(g=><button key={g.id} disabled={busy} onClick={()=>openGuide(g)}>{guideQuestion(g.title)}</button>)}</div>}
        {reply.guide&&<>
          {reply.intent!=='step'&&reply.intent!=='handoff'&&<><ol>{reply.guide.steps.map((s,n)=><li key={n}>{s}</li>)}</ol>
            <p className="employee-handoff"><b>接下来谁接手</b> {reply.guide.next}</p></>}
          {reply.guide.id==='action-review'&&<ActionCounts/>}
          <div className="employee-turn-actions">
            <button className="employee-link" onClick={()=>go(reply.guide!.page,reply.guide!.view)}>带我去工作区 <WorkspaceIcon name="arrow"/></button>
            {reply===last&&reply.intent!=='handoff'&&<div className="employee-picks">
              {currentStep(reply)>1&&<button disabled={busy} onClick={()=>follow('上一步')}>上一步</button>}
              {currentStep(reply)<reply.guide.steps.length&&<button disabled={busy} onClick={()=>follow('下一步怎么做？')}>{currentStep(reply)?'接着往下看':'带我从头走一遍'}</button>}
              <button disabled={busy} onClick={()=>follow('谁来接手？')}>谁来接手？</button>
            </div>}
          </div>
        </>}
        {reply.learnable&&home&&<GuideFeedback question={question} page={page} reply={reply} guides={home.guides} busy={busy} openGuide={openGuide}/>}
        <p className="employee-encouragement"><WorkspaceIcon name="new-products"/>{encouragement}</p>
      </article>)}
      {busy&&<p className="employee-working" role="status">我来瞧瞧…</p>}
      {error&&<p role="alert">{error} {!home&&<button className="btn" onClick={()=>{setError('');setHomeAttempt(n=>n+1);}}>再试一次</button>}</p>}
    </div>
    <form className="employee-composer" onSubmit={e=>{e.preventDefault();ask();}}>
      <div className="employee-compose-head"><label htmlFor="employee-question">{mode==='public'?'想查什么公开资料？':'想问点什么？'}</label>
        <label className="employee-scope">去哪儿找 <select aria-label="去哪儿找（查询范围）" value={mode} disabled={busy} onChange={e=>{setLinkedSku('');setMode(e.target.value as Mode);}}>
          <option value="auto">让小品选</option><option value="internal">内部业务与操作</option><option value="public">外部公开资料</option></select></label>
      </div>
      {linkedSku&&mode!=='public'&&<button type="button" className="employee-linked-sku" disabled={busy} aria-label={'取消追问 '+linkedSku} onClick={()=>setLinkedSku('')}>
        <span>接着问 {linkedSku}</span><WorkspaceIcon name="close"/>
      </button>}
      <div className="employee-input"><textarea ref={input} id="employee-question" maxLength={600} rows={1}
        placeholder={mode==='public'?'仅查询公开资料，请勿填写客户或订单信息':linkedSku?'这款多少钱？':last?.guide?'下一步怎么做？':page==='wholesale'?'输入完整 SKU 和“批发价”':'输入问题，或点上方提问'} value={draft} disabled={busy} onChange={e=>setDraft(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){e.preventDefault();if(home&&!busy)ask();}}}/>
        <button className="employee-send" disabled={!home||busy||!draft.trim()}>问小品<WorkspaceIcon name="arrow"/></button>
      </div>
      <small>{home?.connection?.configured?`需要模型理解时，问题会交给${home.connection.label}${home.connection.region?'（'+home.connection.region+'）':''}。客户和订单资料别放进来哦。`:'现在由本地岗位手册和业务台账帮你解答。'}</small>
    </form>
  </dialog>;
}
