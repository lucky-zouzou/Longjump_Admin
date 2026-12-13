// The source key includes its warehouse or site/channel. A shared SKU is not an id.
export function warehouseLink(view,entity){
 return '/?'+new URLSearchParams({page:'warehouse-ledger',view,entity});
}
export function warehouseCaseLink(caseKey,sourceVersion=''){
 if(typeof caseKey!=='string')return '';
 const sourcePrefix='closure:warehouse-source:',receiptPrefix='closure:warehouse-return:',rulePrefix='closure:warehouse-rule:';
 if(caseKey.startsWith(rulePrefix)&&caseKey.length>rulePrefix.length)return warehouseLink('rules',caseKey.slice(rulePrefix.length));
 if(caseKey.startsWith(sourcePrefix)&&caseKey.length>sourcePrefix.length){
  const missing=/^missing:(?:pending:)?([^:]+)$/.exec(sourceVersion);
  return missing?warehouseLink('reviews',missing[1]):warehouseLink('sources',caseKey.slice(sourcePrefix.length));
 }
 if(caseKey.startsWith(receiptPrefix)&&caseKey.length>receiptPrefix.length)return warehouseLink('returns',caseKey.slice(receiptPrefix.length));
 return '';
}
export function warehouseTarget(search){
 const query=new URLSearchParams(search),view=query.get('view')||'';
 const tab=['sources','reviews','returns','lots','rules'].includes(view)?view:'sources';
 const entity=view===tab?query.get('entity')||'':'',term=query.get('search')?.trim();
 return {tab,entity,...(!entity&&term?{search:term}:{})};
}
export function reviewBlock(mapping,actor){
 if(!mapping||mapping.status!=='pending')return '此版本已处理，请刷新查看';
 if(!['管理员','财务'].includes(actor.role)||mapping.actor_id===actor.id)return '待另一位管理员或总部财务复核';
 if(mapping.missing)return '原来源本次未返回，先核对同步结果';
 if(mapping.expired)return '千易快照已过期，更新后再核定';
 if(mapping.stale)return '来源已变化，请驳回后按最新库存重提';
 return '';
}
export function warehouseWorklist(data,{tab,entity='',filter='',warehouse='',ruleScope='',search='',page=0}){
 const term=search.trim().toLowerCase();
 const isReview=tab==='reviews',items=isReview?data.mappings:data[tab];
 const ownerNames=new Map(data.owners.map(o=>[o.id,o.name])),warehouseNames=new Map(data.warehouses.map(w=>[w.key,w.name]));
 const filtered=items.filter(item=>{
  if(entity&&entity!==(tab==='sources'?item.key:item.id))return false;
  const source=isReview?item.source:item;
  if(warehouse&&warehouse!==source.warehouseKey)return false;
  if(ruleScope&&(!source.valid||!source.fresh||!source.total||(source.kind==='factory'?source.ownerKind:'exclusive')!==ruleScope))return false;
  if(filter==='maintenance'){
   if(!item.maintenance)return false;
  }else if(filter==='history'){
   if(!item.maintenance||!item.history)return false;
  }else if(filter==='attention'){
   if(!['pending','stale','review'].includes(item.state))return false;
  }else if(filter==='ready'){
   if(!isReview||reviewBlock(item,data.actor))return false;
  }else if(filter&&filter!==(tab==='sources'?item.state:item.status))return false;
  if(!term)return true;
  return [source.reference,source.sku,source.site,source.channel,source.warehouseName,item.sourceReference,
   item.ownerName,item.active?.owner_name,item.pending?.owner_name,item.lotCode,item.lot_code,item.warehouse_key,ownerNames.get(item.owner_id),warehouseNames.get(item.warehouse_key),
   ...(isReview?item.allocations.flatMap(r=>[r.ownerName,r.lotCode,r.warehouseName]):[])
  ].some(value=>String(value??'').toLowerCase().includes(term));
 });
 const pageSize=40,pages=Math.max(1,Math.ceil(filtered.length/pageSize)),current=Math.min(page,pages-1);
 return {rows:filtered.slice(current*pageSize,(current+1)*pageSize),total:filtered.length,pages,current};
}
