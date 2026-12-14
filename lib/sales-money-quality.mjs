// A zero-valued foreign placeholder is not proof of zero sales. Keep the
// provider currency as evidence; never relabel or convert its number as local money.
export const SITE_MONEY=Object.freeze({'印尼':'IDR','马来西亚':'MYR','菲律宾':'PHP','泰国':'THB','越南':'VND'});
export function qianyiMoneyQuality({currency,amount,sourceAmount,site,expectedCurrency=SITE_MONEY[site]}){
 const suspect=currency==='USD'&&Number(amount??sourceAmount)===0&&(amount??sourceAmount)!=null&&expectedCurrency&&expectedCurrency!=='USD';
 return {amount:suspect?null:amount,expectedCurrency:expectedCurrency||null,moneyIssue:suspect?'千易零金额 USD 与店铺币种不一致，待核对原单':''};
}
export function salesMoneySql(a='r',byShop=false){
 if(!/^[a-z]+$/.test(a))throw Error('Invalid SQL alias');
 const siteCurrency=`CASE ${a}.site ${Object.entries(SITE_MONEY).map(([s,c])=>`WHEN '${s}' THEN '${c}'`).join(' ')} END`;
 // A locally configured USD shop is valid; use its linked source identity before the country fallback.
 const expected=byShop?`COALESCE((SELECT NULLIF(sh.currency,'') FROM qianyi_shops sh WHERE sh.id=${a}.shop_id),${siteCurrency})`:`COALESCE((SELECT CASE WHEN MIN(sh.currency)=MAX(sh.currency) THEN MIN(sh.currency) END FROM erp_sale_links ml JOIN erp_facts mf ON mf.id=ml.fact_id JOIN qianyi_shops sh ON sh.id=mf.shop_id WHERE ml.sales_record_id=${a}.id),${siteCurrency})`;
 const suspect=`(${a}.source_ref LIKE 'QIANYI:%' AND ${a}.currency='USD' AND (${a}.reported_amount=0 OR ${a}.reported_amount IS NULL) AND ${expected} IS NOT NULL AND ${expected}<>'USD')`;
 return {suspect,expected,amount:`CASE WHEN ${suspect} THEN NULL ELSE ${a}.reported_amount END`};
}
