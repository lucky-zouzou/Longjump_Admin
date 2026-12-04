// Deliberately broad order-of-magnitude limits, not exchange-rate quotations.
// Monthly rates still require an evidenced finance decision. These limits catch
// wrong currencies, inverted rates and missing decimal places at entry time.
export const FINANCE_CURRENCIES=Object.freeze({CNY:'人民币',USD:'美元',MYR:'马币',IDR:'印尼盾',THB:'泰铢',VND:'越南盾',PHP:'菲律宾比索'});
const bounds={USD:[1,20],MYR:[.1,10],IDR:[.00001,.01],THB:[.02,2],VND:[.000005,.01],PHP:[.01,1]};
export function financialRateIssue(currency,value){
 if(!Object.hasOwn(FINANCE_CURRENCIES,currency))return '请选择有效币种';
 const rate=Number(value);
 if(value==null||String(value).trim()===''||!Number.isFinite(rate)||rate<=0)return '请填写大于零的汇率';
 if(currency==='CNY')return rate===1?'':'人民币汇率固定为 1';
 const [min,max]=bounds[currency];
 return rate<min||rate>max?`${FINANCE_CURRENCIES[currency]}（${currency}）汇率数量级异常，请核对币种、小数位和方向：1 ${currency} 兑换多少人民币` : '';
}
