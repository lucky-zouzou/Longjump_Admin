import {financeAccess} from './finance-ledger.mjs';
import {financeRows as rows,assertFinanceOpen} from './finance-periods.mjs';
import {qianyiMoneyQuality,SITE_MONEY} from './sales-money-quality.mjs';
export async function readFinanceSalesSource(db,actor,q){
 await financeAccess(db,actor);
 const report=await db.prepare('SELECT id,business_date,site,channel,source_batch_ref,reversed_at FROM sales_imports WHERE id=?').bind(String(q.source||'')).first();
 if(!report)throw Object.assign(Error('来源日报不存在'),{status:404});
 let closed=false;try{await assertFinanceOpen(db,report.business_date);}catch(e){if(e.status!==409)throw e;closed=true;}
 const page=Math.max(1,Math.min(10000,Math.floor(Number(q.page)||1))),limit=50;
 const currency=String(q.currency||'');if(currency&&!/^[A-Z]{3}$/.test(currency))throw Object.assign(Error('币种无效'),{status:400});
 const filter=currency?' AND s.currency=?':'',args=[report.id,...(currency?[currency]:[])];
 const sql=`FROM erp_facts f JOIN erp_sale_links l ON l.fact_id=f.id JOIN sales_records s ON s.id=l.sales_record_id LEFT JOIN qianyi_shops sh ON sh.id=f.shop_id WHERE s.import_id=? AND f.kind='sale' AND f.revision=(SELECT MAX(x.revision) FROM erp_facts x JOIN erp_sale_links xl ON xl.fact_id=x.id JOIN sales_records xs ON xs.id=xl.sales_record_id WHERE x.kind=f.kind AND x.source_key=f.source_key AND xs.import_id=s.import_id)${filter}`;
 const count=await db.prepare('SELECT COUNT(*) total '+sql).bind(...args).first();
 const facts=await rows(db,'SELECT f.id,f.revision,f.order_id,f.line_id,f.shop_id,f.site,f.channel,f.payload_json,sh.name shopName,sh.currency shopCurrency '+sql+' ORDER BY f.order_id,f.line_id LIMIT ? OFFSET ?',[...args,limit,(page-1)*limit]);
 return {report,closed,page,limit,total:count.total,expectedCurrency:SITE_MONEY[report.site]||null,rows:facts.map(f=>{const d=JSON.parse(f.payload_json),quality=qianyiMoneyQuality({...d,site:f.site,expectedCurrency:f.shopCurrency||undefined});return {id:f.id,revision:f.revision,order:f.order_id,line:f.line_id,shopId:f.shop_id,shopName:f.shopName||f.shop_id,sku:d.sku,qty:d.qty,currency:d.currency,sourceAmount:d.sourceAmount??d.amount,amount:quality.amount,expectedCurrency:quality.expectedCurrency,issue:d.moneyIssue||quality.moneyIssue};}),financeHref:'/?page=cost-profit&view=finance&financeTab=sources&month='+report.business_date.slice(0,7)};
}
