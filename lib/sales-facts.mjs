import {shopFilter,shopDays} from './sales-shop-scope.mjs';
import {salesMoneySql} from './sales-money-quality.mjs';
// Shared source for monthly targets and daily briefings. Call inside one db.batch
// so revenue, store-level advertising and completeness use the same snapshot.
export function salesFactStatements(db, from, to, scope={sql:'',args:[]},personal=null) {
 const money=salesMoneySql('r',!!personal),f=scope,args=[from,to,...f.args];
 return [
  db.prepare(`SELECT * FROM (WITH r AS (SELECT * FROM ${personal?'operating_shop_records':'operating_sales_records'} WHERE reversed_at IS NULL${personal?' AND '+shopFilter:''} AND business_date BETWEEN ? AND ? AND channel IN ('TikTok','Shopee')${f.sql}), repeated_values AS (
   SELECT business_date,site,channel,COALESCE(currency,'UNKNOWN') currency,ad_cost FROM r WHERE ad_cost>0 GROUP BY business_date,site,channel,COALESCE(currency,'UNKNOWN'),ad_cost HAVING COUNT(DISTINCT sku)>=3
  ), repeated AS (SELECT DISTINCT business_date,site,channel,currency FROM repeated_values), grouped AS (
   SELECT business_date date,site,channel,COALESCE(currency,'UNKNOWN') currency,SUM(qty) qty,SUM(${money.amount}) revenue,SUM(ad_cost) adCost,
   COUNT(DISTINCT CASE WHEN (${money.amount}) IS NULL THEN id END) revenueMissing,COUNT(DISTINCT CASE WHEN ad_cost IS NULL THEN id END) costMissing
   FROM r GROUP BY business_date,site,channel,COALESCE(currency,'UNKNOWN')
  ) SELECT g.*,CASE WHEN x.business_date IS NULL THEN 0 ELSE 1 END repeated FROM grouped g
   LEFT JOIN repeated x ON x.business_date=g.date AND x.site=g.site AND x.channel=g.channel AND x.currency=g.currency)`).bind(...(personal?[personal.ids]:[]),...args),
  db.prepare(`SELECT business_date date,site,channel,currency,amount FROM sales_ad_spend WHERE ${personal?'0 AND ':''}deleted_at IS NULL AND business_date BETWEEN ? AND ? AND channel IN ('TikTok','Shopee')${f.sql}`).bind(...args),
  db.prepare(`SELECT DISTINCT business_date date,site,channel FROM ${personal?'('+shopDays+')':'sales_complete_imports'} WHERE 1 AND business_date BETWEEN ? AND ? AND channel IN ('TikTok','Shopee')${f.sql}`).bind(...(personal?[personal.ids,personal.count]:[]),...args),
 ];
}
