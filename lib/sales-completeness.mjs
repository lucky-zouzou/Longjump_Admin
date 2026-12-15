// A SKU/day summary has no order-line identity. A second summary for the same
// scope may overlap even when every number, filename and batch reference differs.
export const overlapMessage='同日同站点渠道已有该 SKU 销量，无法证明报表不重叠；本批未写入、未扣库。请在导入历史修订原批次（填写累计正确数量），不要换文件或批次追加。';
export function completeSalesDates(imports,sales=[]){
 const batches=new Map(),overlaps=new Set();
 // One conflicting batch is enough to exclude the entire day. Keep only the
 // first batch per SKU instead of serialising every row into a composite key.
 for(const r of sales){
  const day=r.business_date;
  if(!(r.qty>0)||r.reversed_at||overlaps.has(day))continue;
  let skus=batches.get(day);
  if(!skus)batches.set(day,skus=new Map());
  const sku=r.sku??null;
  if(!skus.has(sku))skus.set(sku,r.import_id);
  else if(skus.get(sku)!==r.import_id)overlaps.add(day);
 }
 return [...new Set(imports.filter(r=>!r.reversed_at&&['complete','zero'].includes(r.report_kind)&&!overlaps.has(r.business_date)).map(r=>r.business_date))];
}
