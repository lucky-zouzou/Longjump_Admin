// Only an exact code or a unique ASCII-case equivalent is evidence of identity.
// Do not remove suffixes, punctuation, spaces within a code, or guess colour names.
const key = value => String(value ?? '').trim().replace(/[a-z]/g, c => c.toUpperCase());
export function qianyiSkuMatcher(catalog) {
 const exact = new Set(catalog.map(r => r.sku)), folded = new Map();
 for (const sku of exact) { const k = key(sku); if (!folded.has(k)) folded.set(k, []); folded.get(k).push(sku); }
 return source => {
  const sku = String(source ?? '').trim();
  if (exact.has(sku)) return {sourceSku:sku, sku, method:'exact', candidates:[]};
  const candidates = folded.get(key(sku)) || [];
  return {sourceSku:sku, sku:candidates.length===1?candidates[0]:null, method:candidates.length===1?'case':candidates.length?'ambiguous':'missing', candidates};
 };
}
// Both the physical mirror and the warehouse ledger receive showEmpty rows.
// Validate the breakdown before deciding that an unknown code has no stock.
export function classifyQianyiStock(row, match) {
 const {sku,method}=match(row.sku);
 if(['total','available','allocated','unavailable'].some(k=>!Number.isSafeInteger(row[k])||row[k]<0))return {sku,status:'invalid'};
 if(row.total!==row.available+row.allocated+row.unavailable)return {sku,status:'imbalance'};
 if(sku)return {sku,status:'matched'};
 if(row.total===0)return {sku,status:'empty'};
 return {sku,status:method==='ambiguous'?'ambiguous':'unmatched'};
}
export function resolveQianyiRows(rows, match) {
 const merged = new Map(), unresolved = [], mappings = new Map();
 for (const row of rows) {
  const result = match(row.sku);
  if (!result.sku) { unresolved.push(result); continue; }
  if (result.method==='case') mappings.set(result.sourceSku,result);
  const k = JSON.stringify([result.sku,row.currency]);
  if (!merged.has(k)) merged.set(k,{sku:result.sku,currency:row.currency,qty:0,amount:0});
  const target = merged.get(k); target.qty += row.qty;
  target.amount = target.amount===null || row.amount===null ? null : Math.round((target.amount+row.amount)*10000)/10000;
 }
 return {rows:[...merged.values()],unresolved:[...new Map(unresolved.map(r=>[r.sourceSku,r])).values()],mappings:[...mappings.values()]};
}
export function qianyiMatchingReport(catalog, products, daily) {
 const match=qianyiSkuMatcher(catalog), source=new Map();
 for (const p of products) if(p.sku)source.set(p.sku,{sourceSku:p.sku,title:String(p.title||''),qty:0,groups:new Set()});
 for(const d of daily)for(const g of d.groups)for(const r of g.rows){
  if(!source.has(r.sku))source.set(r.sku,{sourceSku:r.sku,title:'',qty:0,groups:new Set()});
  const x=source.get(r.sku);x.qty+=r.qty;x.groups.add(`${g.site} / ${g.channel}`);
 }
 const rows=[...source.values()].map(r=>({...r,...match(r.sourceSku),groups:[...r.groups]})).sort((a,b)=>b.qty-a.qty||a.sourceSku.localeCompare(b.sourceSku));
 return {catalogCount:catalog.length,total:rows.length,exact:rows.filter(r=>r.method==='exact').length,case:rows.filter(r=>r.method==='case').length,unresolved:rows.filter(r=>!r.sku).length,orderUnresolved:rows.filter(r=>!r.sku&&r.qty>0).length,rows};
}
