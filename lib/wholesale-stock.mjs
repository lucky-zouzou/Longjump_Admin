import {currentShareSql} from './campaign-stock.mjs';
import {WholesaleError} from './wholesale.mjs';

// Use one bounded JSON parameter, including for orders with hundreds of lines.
// Each SKU can use one checked, transferable return lot from another customer.
// Approval passes no customer here: its chosen lot is already reserved separately.
const shortages=`WITH requested AS (
  SELECT json_extract(value,'$.sku') sku, sum(json_extract(value,'$.qty')) qty FROM json_each(?) GROUP BY 1
), warehouse AS (
  SELECT b.sku, CASE WHEN count(*)=2 AND min(b.reserved_qty)>=0 AND min(b.qty-b.reserved_qty)>=0
    AND min(typeof(b.qty)='integer' AND typeof(b.reserved_qty)='integer')=1
    THEN max(0,min(sum(b.qty),coalesce(p.available,sum(b.qty)))-sum(b.reserved_qty)) END available
  FROM inventory_balances b
  LEFT JOIN qianyi_physical_stock p ON p.site=b.site AND p.sku=b.sku AND p.state='current'
    AND EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')
  WHERE b.site='印尼' AND b.channel IN ('TikTok','Shopee') AND b.sku IN (SELECT sku FROM requested)
    AND ${currentShareSql}
  GROUP BY b.sku
), direct AS (
  SELECT sku,max(available) available FROM wholesale_offsite_balance
  WHERE customer_id<>? AND available>0 AND sku IN (SELECT sku FROM requested) GROUP BY sku
)
SELECT r.sku,r.qty,w.available,coalesce(d.available,0) direct
FROM requested r LEFT JOIN warehouse w USING(sku) LEFT JOIN direct d USING(sku)
WHERE r.qty>coalesce(w.available,0)+coalesce(d.available,0)`;

// Run the very same check under the operation's write lock. A successful
// application is a request only. The reservation still belongs to approval.
export async function guardWholesaleStock(db,items,customerId=null){
  if(!items.length)return {sql:'1=1',args:[]};
  const at=new Date().toISOString();
  const args=[JSON.stringify(items.map(({sku,qty})=>({sku,qty}))),at,at,customerId];
  const row=await db.prepare(shortages+' LIMIT 1').bind(...args).first();
  if(row){
    const {sku,qty,available,direct}=row;
    if(available==null)throw new WholesaleError(409,`SKU ${sku} 仓库库存待核实，仓外可直转${direct}件。请刷新库存或调整数量。`);
    if(!available&&!direct)throw new WholesaleError(409,`SKU ${sku} 库存不足：仓库可用0件，仓外可直转0件。请移除该商品、换款或等待补货。`);
    throw new WholesaleError(409,`SKU ${sku} 库存不足：申请${qty}件，仓库可用${available}件，仓外可直转${direct}件。请将数量调至${available+direct}件以内或移除该商品。`);
  }
  return {sql:`NOT EXISTS (${shortages})`,args};
}

// Only expose the two quantity limits. No other seller's customer, order,
// receipt, custodian or location is needed to validate a draft.
export async function addTransferLimits(db,products,customers){
  const visible=new Set(customers.map(c=>c.id));
  const {results}=await db.prepare(`SELECT sku,customer_id,max(available) available
    FROM wholesale_offsite_balance WHERE available>0 GROUP BY sku,customer_id
    ORDER BY sku,available DESC,customer_id`).all();
  const limits=new Map();
  for(const lot of results){
    if(!limits.has(lot.sku))limits.set(lot.sku,[]);
    const top=limits.get(lot.sku);
    if(top.length<2)top.push(lot);
  }
  for(const product of products){
    const [best,other]=limits.get(product.sku)||[];
    product.offsiteAvailable=best?.available??0;
    if(best&&visible.has(best.customer_id)&&best.available!==(other?.available??0)){
      product.offsiteExcludedCustomerId=best.customer_id;
      product.offsiteAlternateAvailable=other?.available??0;
    }
  }
}
