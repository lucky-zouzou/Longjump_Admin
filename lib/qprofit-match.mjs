// Source amounts stay untouched. Only effectiveCost is attributable to the
// income row. A consumed advance is still visible for audit but has no second cost.
const MAX_CANDIDATES=8;
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const text=value=>typeof value==='string'?value.trim():'';
const code=value=>/^(?:[-—–]+|0+|N\/?A|NULL|无|未知)$/i.test(text(value))?'':text(value);
const codes=list=>new Set(Array.isArray(list)?list.map(code).filter(Boolean):[]);
const missing=value=>value==null||value===0;
const positive=value=>Number.isFinite(value)&&value>0;

function describe(row){
 const erp=code(row.erpNo),platform=codes(row.platformNos),refs=codes(row.refs);
 const reference=code(row.reference);
 const scope=JSON.stringify([row.shopId,row.currency]);
 // Do not conflate a platform identifier with an unrelated ERP identifier.
 // An explicit source reference may point to either namespace.
 const keys=[];
 if(erp)keys.push('e'+erp);
 for(const n of platform)keys.push('p'+n);
 for(const n of refs)keys.push('r'+n);
 // QERP's 参考号 points to the OTHER document's 线上单号, never to an ERP ID.
 if(reference)keys.push('b'+reference);
 return {row,scope,erp,platform,refs,reference,keys,multi:platform.size>1||refs.size>1};
}

function shapeError(row){
 if(row.locked===true)return '单据所属月份已关账';
 if(!text(row.shopId)||!text(row.currency))return '店铺或币种缺失';
 if(row.cancelled||row.sample||row.documentType==='退货单')return '取消、样品或退货单不能自动归集或手工转入成本';
 if(row.skuItems?.length>1)return '多商品订单需核对明细，不可整单转入成本';
 if(row.kind==='advance'){
  if(!missing(row.income))return '预先单自身已有收入，不能将成本转给其他单';
  if(!positive(row.cost))return '预先单缺少正向总成本或存在成本冲回';
 }else if(row.kind==='match'){
  if(!positive(row.income))return '匹配单缺少正向收入或存在退款';
  if(!missing(row.cost))return '匹配单已有成本或成本冲回，不能再次关联';
 }else return '仅支持匹配单与预先单关联';
 return '';
}

function referenceConflict(a,b){
 if(!a.refs.size||(!b.erp&&!b.platform.size&&!b.refs.size))return false;
 for(const ref of a.refs)if(ref===b.erp||b.platform.has(ref)||b.refs.has(ref))return false;
 return true;
}

function pairError(m,a){
 const left=m.row,right=a.row;
 if(left.shopId!==right.shopId)return '不能跨店铺匹配成本';
 if(left.currency!==right.currency)return '不能跨币种匹配成本';
 if(code(left.sku)&&code(right.sku)&&code(left.sku)!==code(right.sku))return '两张单据的 SKU 不一致';
 if(left.qty!=null&&right.qty!=null&&left.qty!==right.qty)return '两张单据的商品数量不一致';
 if(code(left.warehouse)&&code(right.warehouse)&&code(left.warehouse)!==code(right.warehouse))return '两张单据的仓库不一致';
 if(m.reference||a.reference){
  if(m.platform.size!==1||a.platform.size!==1||
    (m.reference&&!a.platform.has(m.reference))||(a.reference&&!m.platform.has(a.reference)))
   return '参考号与对方线上单号不符，请核对原单';
 }else if(m.platform.size&&a.platform.size&&(m.platform.size!==a.platform.size||[...m.platform].some(p=>!a.platform.has(p))))return '平台单号不一致，请核对合并或拆分订单';
 if(referenceConflict(m,a)||referenceConflict(a,m))return '显式关联单号与对方单据不一致';
 return '';
}

export function assertProfitLink(match,advance){
 if(!match||!advance||!text(match.id)||!text(advance.id)||match.id===advance.id)fail('请选择两张有效的原始单据');
 if(match.kind!=='match'||advance.kind!=='advance')fail('请选择收入匹配单及对应的成本预先单');
 const message=shapeError(match)||shapeError(advance)||pairError(describe(match),describe(advance));
 if(message)fail(message);
}

// Cap index buckets as well as output. A malformed bulk export with one
// repeated order number must not produce a Cartesian product of candidates.
function addToIndex(index,item){
 let group=index.get(item.scope);
 if(!group){group=new Map();index.set(item.scope,group);}
 for(const key of item.keys){
  let bucket=group.get(key);
  if(!bucket){bucket=[];group.set(key,bucket);}
  if(bucket.length<=MAX_CANDIDATES)bucket.push(item);
 }
}

function peers(index,item){
 const group=index.get(item.scope),found=new Set();
 if(group)for(const key of item.keys){
  const n=key.slice(1);
  const variants=key[0]==='r'?[key,'e'+n,'p'+n]:key[0]==='b'?['p'+n]:
   key[0]==='p'?[key,'r'+n,'b'+n]:[key,'r'+n];
  for(const variant of variants){
   const bucket=group.get(variant);
   if(bucket)for(const candidate of bucket){
    found.add(candidate);
    if(found.size>MAX_CANDIDATES)return [...found];
   }
  }
 }
 return [...found];
}

function initial(row){
 const result={...row,status:'conflict',reason:'',partnerId:'',effectiveCost:null,candidates:[]};
 if(!text(row.shopId)||!text(row.currency))result.reason='店铺或币种缺失';
 else if(row.kind==='match'&&missing(row.cost)&&shapeError(row))result.reason=shapeError(row);
 else if(row.kind==='advance') {
  result.reason=shapeError(row);
  if(!result.reason){result.status='unmatched';result.reason='预先单成本待关联收入';}
 }else if(!['normal','match'].includes(row.kind))result.reason='单据类型待核对';
 else if(!Number.isFinite(row.income))result.reason='缺少订单收入';
 else if(!Number.isFinite(row.cost)||row.cost===0){
  result.status='pending';
  result.reason=row.kind!=='match'?'订单成本待核对':code(row.reference)?
   '未找到对应预先单，请按参考号补查原单或历史月份':'未找到唯一关联的预先单，请核对单号';
 }else {
  // Already costed rows and signed adjustments stand on their own.
  result.status='complete';
  result.effectiveCost=row.cost;
 }
 return result;
}

function connect(m,a,status){
 const reason=status==='manual'?'财务已核对并指定预先单':m.reference&&a.reference?
  '同店同币种，参考号与线上单号双向唯一对应':'同店同币种，双方单号唯一对应';
 Object.assign(m,{status,reason,effectiveCost:a.cost,partnerId:a.id,candidates:[]});
 Object.assign(a,{status:'linked',reason:'成本已归入对应匹配单',effectiveCost:null,partnerId:m.id,candidates:[]});
}

function conflict(row,reason){
 Object.assign(row,{status:'conflict',reason,effectiveCost:null,partnerId:'',candidates:[]});
}

export function matchProfitRows(rows,links=[],returnSignals=[]){
 // An unfinished return is evidence only. Never add a dated income or cost for it.
 const returned=new Set();
 const returnKey=(shop,number)=>JSON.stringify([shop,number]);
 const rememberReturn=r=>{
  for(const n of codes(r.platformNos))returned.add(returnKey(r.shopId,n));
 };
 for(const signal of returnSignals)rememberReturn(signal);
 const hasReturn=item=>[...item.platform].some(n=>returned.has(returnKey(item.row.shopId,n)));
 const result=rows.map(initial);
 const byId=new Map(),advances=new Map(),matches=new Map(),accounted=new Map(),eligible=[];
 for(const row of result){
  if(!text(row.id)||byId.has(row.id))fail('原始行标识为空或重复，请核对导入来源',409);
  byId.set(row.id,row);
  if(row.documentType==='退货单')rememberReturn(row);
  if(row.kind==='normal'&&row.status==='complete')addToIndex(accounted,describe(row));
  if(row.kind!=='match'&&row.kind!=='advance')continue;
  const item=describe(row);
  // Even a duplicate or already costed source sharing a number is evidence
  // against a unique one-to-one link. Never break ties by amount or row order.
  addToIndex(row.kind==='match'?matches:advances,item);
  if(row.kind==='match'&&!row.manualOnly&&!shapeError(row))eligible.push(item);
 }

 // Resolve decisions as a set. Conflicting historical decisions must never
 // depend on SQL return order, and cannot silently fall back to automation.
 const wanted=new Map();
 function assign(id,other,kind){
  if(!wanted.has(id))wanted.set(id,{other,kind});
  else if(wanted.get(id)?.other!==other||wanted.get(id)?.kind!==kind)wanted.set(id,null);
 }
 for(const {matchId,advanceId} of links){
  assign(matchId,advanceId,'match');
  assign(advanceId,matchId,'advance');
 }
 for(const {matchId,advanceId} of links){
  const m=byId.get(matchId),a=byId.get(advanceId);
  let reason='';
  if(!wanted.get(matchId)||!wanted.get(advanceId))reason='人工关联不唯一，请核对成本占用';
  else if(!m||!a)reason='人工关联原单缺失，请重新核对';
  else try{assertProfitLink(m,a);}catch(error){reason=error.message;}
  if(reason){
   if(m)conflict(m,reason);
   if(a)conflict(a,reason);
  }else connect(m,a,'manual');
 }

 for(const m of eligible){
  const row=m.row;
  if(wanted.has(row.id))continue;
  const pool=peers(advances,m);
  if(!pool.length)continue;
  const possible=[];
  let issue='';
  for(const a of pool){
   const detail=a.row.manualOnly?'预先单已由财务撤销匹配，请人工核对':shapeError(a.row)||pairError(m,a);
   if(detail||wanted.has(a.row.id)){issue=detail||'该预先单已被人工指定或需核对';continue;}
   if(possible.length<MAX_CANDIDATES)possible.push(a);
  }
  if(!possible.length){conflict(row,pool.length>MAX_CANDIDATES?'关联候选过多，请核对单号':issue);continue;}
  const [a]=possible;
  if(m.reference||a.reference){
   if(!m.reference||!a.reference||m.reference===a.reference){
    row.reason='只有单向参考号或单号相同，请财务核对原始凭证';
    continue;
   }
   if(!code(row.sku)||!code(a.row.sku)||!positive(row.qty)||!positive(a.row.qty)){
    row.reason='参考号已对应，需补核双方 SKU 和数量';
    continue;
   }
  }
  if(hasReturn(m)||hasReturn(a)){
   row.reason='同店线上单号涉及退货，请先核对退货和成本冲回';
   continue;
  }
  const overlap=peers(accounted,m).length>0||peers(accounted,a).length>0;
  if(overlap||pool.length>1||peers(matches,a).length!==1||m.multi||a.multi){
   row.reason=overlap?'已有普通单记录成本，请核对是否重复归集':pool.length>MAX_CANDIDATES?'关联候选过多，仅列出部分单据，请核对单号':
    m.multi||a.multi?'包含多个单号，请核对合并订单':'双方单据未唯一对应，请核对关联';
   row.candidates=possible.map(x=>x.row.id);
   continue;
  }
  connect(row,a.row,'auto');
 }
 return result;
}
