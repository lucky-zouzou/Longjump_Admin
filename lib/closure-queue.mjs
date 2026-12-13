// A group is a view, never a replacement for the individual source keys / versions.
export function caseGroup(kind,scope,key){
 if(kind==='stock'&&scope?.site&&scope.sku)return JSON.stringify([kind,scope.site,scope.sku]);
 if(kind==='transport'&&scope?.legId)return JSON.stringify([kind,scope.legId]);
 return JSON.stringify(['single',key]);
}
function urgency(row){
 // A supervisor's explicit assignment or pending review must not vanish when
 // catalog membership changes. Only unassigned housekeeping is filed away.
 if((row.maintenance||row.scope.maintenance)&&!row.ownerId&&!row.needsTransfer&&!row.submitted&&!row.sourceChanged&&!row.awaitingRecheck&&['open','unregistered'].includes(row.state))return 'maintenance';
 if(row.needsTransfer||row.scope.blocking===true||
   ['integrity','source_revision'].includes(row.kind)||
   (row.kind==='treasury'&&['closure:treasury:accounts','closure:treasury:bank-account'].includes(row.key)))return 'urgent';
 return 'attention';
}
const order={urgent:0,attention:1,maintenance:2};
export function closureQueue(records,p,today){
 const queues={
  unassigned:r=>!r.ownerId,overdue:r=>!!r.reviewDate&&r.reviewDate<today,
  handoff:r=>!!r.needsTransfer,submitted:r=>!!r.submitted&&!r.needsTransfer,
  recheck:r=>r.awaitingRecheck||r.sourceChanged||r.state==='recheck'
 };
 const tier=p.tier||'active';
 if((p.queue&&!Object.hasOwn(queues,p.queue))||(tier!=='active'&&!Object.hasOwn(order,tier)))
  throw Object.assign(Error('请选择有效的跟进队列'),{status:400});
 const groups=new Map();
 for(const r of records){
  if(r.state==='resolved')continue;
  const id=caseGroup(r.kind,r.scope,r.key);
  const risk=urgency(r);
  if(!groups.has(id))groups.set(id,{id,tier:risk,kind:r.kind,rows:[]});
  const group=groups.get(id);
  if(order[risk]<order[group.tier])group.tier=risk;
  group.rows.push({...r,overdue:queues.overdue(r)});
 }
 const summary={total:0,urgent:0,attention:0,maintenance:0,kinds:{},sources:0};
 for(const k of Object.keys(queues))summary[k]=0;
 const search=String(p.search||'').trim().slice(0,100).toLowerCase();
 const sortKey=r=>r.needsTransfer?0:r.awaitingRecheck?1:r.overdue?2:queues.recheck(r)?3:!r.ownerId?4:5;
 const compare=(a,b)=>sortKey(a)-sortKey(b)||(a.reviewDate||'').localeCompare(b.reviewDate||'')||a.key.localeCompare(b.key);
 const filtered=[];
 for(const g of groups.values()){
  summary[g.tier]++;
  if(g.tier!=='maintenance'){summary.total++;summary.sources+=g.rows.length;}
  if(tier==='active'?g.tier==='maintenance':tier!==g.tier)continue;
  for(const [k,match] of Object.entries(queues))if(g.rows.some(match))summary[k]++;
  summary.kinds[g.kind]=(summary.kinds[g.kind]||0)+1;
  if(p.kind&&p.kind!==g.kind&&p.kind!=='handoff')continue;
  // A narrow filter must not silently select another owner's subtask.
  const rows=g.rows.filter(r=>(p.kind!=='handoff'||r.needsTransfer)&&(!p.queue||queues[p.queue](r))
   &&(!p.owner||r.ownerId===p.owner)&&(!search||JSON.stringify([r.issue,r.scope,r.evidence]).toLowerCase().includes(search)));
  if(rows.length)filtered.push({...g,rows:rows.sort(compare)});
 }
 filtered.sort((a,b)=>order[a.tier]-order[b.tier]||compare(a.rows[0],b.rows[0]));
 const pages=Math.max(1,Math.ceil(filtered.length/40)),page=Math.min(pages,Math.max(1,Math.floor(Number(p.page))||1));
 const items=filtered.slice((page-1)*40,page*40).flatMap(g=>g.rows.map(r=>({...r,groupId:g.id,tier:g.tier})));
 return {summary,total:filtered.length,sourceCount:filtered.reduce((n,g)=>n+g.rows.length,0),page,pages,items};
}
