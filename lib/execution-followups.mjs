// Workflow progress is independent from bank and invoice reconciliation.
// All amounts are minor units. Never prorate funds across shops.
const sum=(xs,key)=>xs.reduce((n,x)=>n+x[key],0);
const current=events=>events.filter(e=>!events.some(x=>x.action==='reverse'&&x.data.eventId===e.id));
const latest=(xs,action)=>xs.filter(e=>e.action===action).at(-1);
const settled=r=>['cancelled','rejected'].includes(r.status);
export function adFunds(r,events){
 const lines=r.data.lines.map(l=>({lineId:l.id,shopId:l.shopId,shop:l.shopName||l.shop,account:l.account,budget:l.amountMinor,funded:0,charged:0,returned:0}));
 const missing=[];
 for(const e of events){
  if(e.action==='recharge'){
   const line=lines.find(l=>l.lineId===e.data.lineId);if(line)line.charged+=e.data.amountMinor;
  }else if(['payment','returnFunds'].includes(e.action)){
   const allocation=e.data.allocations||events.find(s=>s.action==='assignAdvance'&&s.data.eventId===e.id)?.data.allocations;
   if(!allocation&&lines.length>1){missing.push(e.id);continue;}
   for(const l of lines)l[e.action==='payment'?'funded':'returned']+=allocation?(allocation[l.lineId]||0):e.data.amountMinor;
  }
 }
 for(const l of lines)l.available=l.funded-l.charged-l.returned;
 return {lines,missing};
}
export function procurementWaiver(es){
 const requested=latest(es,'waiverRequest'),decision=latest(es,'waiverReview');
 return !requested?null:decision?.data.eventId===requested.id?decision.data.decision:'pending';
}
async function query(db,sql,to){
 const q=await db.prepare(sql).bind(to).all();
 if(q.success!==true||!Array.isArray(q.results))throw Error('执行财务来源读取失败，请刷新');
 return q.results.map(d=>({...d,data:JSON.parse(d.data_json)}));
}
export async function financialFollowups(db,records,to){
 if(!records.length)return [];
 const docs=await query(db,"SELECT * FROM finance_documents WHERE kind IN ('supplier_bill','supplier_payment','supplier_allocation') AND business_date<=? ORDER BY revision",to);
 const active=[...new Map(docs.map(d=>[d.kind+'|'+d.business_key,d])).values()].filter(d=>d.status==='active');
 const allocations=active.filter(d=>d.kind==='supplier_allocation');
 const allocated=(xs,key)=>allocations.filter(d=>xs.some(x=>x.business_key===d.data[key])).reduce((n,d)=>n+(d.data.effect===-1?-1:1)*d.amount_minor,0);
 const output=[];
 for(const r of records){
  const es=current(r.events),base={id:r.id,kind:r.kind,reference:r.reference,currency:r.currency,ownerId:r.actor_id};
  if(r.kind==='procurement'){
   const own=active.filter(d=>d.data.executionId===r.id),bills=own.filter(d=>d.kind==='supplier_bill'),payments=own.filter(d=>d.kind==='supplier_payment');
   const billed=sum(bills,'amount_minor'),paid=sum(payments,'amount_minor'),offset=allocated(bills,'debtKey'),applied=allocated(payments,'cashKey');
   const legacy=settled(r)&&!!(paid||billed),terms=latest(es,'creditTerms'),waiver=procurementWaiver(es);
   const arrived=latest(es,'receive'),assets=latest(es,'asset'),needed=!!(arrived||assets||paid||billed);
   const due=terms?.data.nextDate||arrived?.business_date||r.business_date;
   const amount=r.data.amountMinor;
   let issue='';
   if(legacy)issue='已关闭采购仍有有效应付或付款，请先核实并解除核销';
   else if(needed&&!settled(r)&&waiver!=='approve'){
    if(waiver==='pending')issue='无需付款待独立复核';
    else if(billed<amount)issue=billed?'待补足采购应付':'待登记采购应付';
    else if(paid<billed)issue='采购未付清';
    else if(offset!==billed||applied!==paid)issue='采购付款待核销';
   }
   output.push({...base,issue,legacy,billed,paid,offset,applied,waiver,due,credit:!!terms&&due>to,arrived:!!arrived,assetPosted:!!assets,closed:!issue&&(needed||settled(r))});
  }else if(r.kind==='advertising'&&!settled(r)){
   const funds=adFunds(r,es),advance=r.paidMinor-r.rechargedMinor-r.returnedMinor;
   const last=es.filter(e=>['payment','returnFunds','recharge','carryAdvance','assignAdvance'].includes(e.action)).at(-1);
   const carry=last?.action==='carryAdvance'?last.data:null;
   const due=carry?.nextDate||last?.business_date||r.business_date;
   const issue=funds.missing.length?'待核实历史分店拨款':advance>0?(carry?'结转广告备用金待处理':'广告备用金待充值或退回'):'';
   output.push({...base,issue,advance,funds,carry,due,credit:!!carry&&due>to,ownerId:carry?.ownerId||r.actor_id});
  }
 }
 return output;
}
