import {financialRateIssue} from './finance-rate-validation.mjs';

export function cnyCents(value){
 const input=String(value??'').trim();
 if(!['string','number'].includes(typeof value)||!/^\d{1,10}(?:\.\d{1,2})?$/.test(input))throw Error('人民币报价须为正数，最多两位小数');
 const [whole,fraction='']=input.split('.');
 const cents=Number(whole)*100+Number(fraction.padEnd(2,'0'));
 if(cents<=0)throw Error('人民币报价须为正数，最多两位小数');
 return cents;
}

// Keep every decimal supplied by the provider. Divide once, rounding half up
// to a multiple of 100 IDR, without rounding first to whole rupiah.
export function convertCnyQuote(standardCny,minimumCny,rate){
 const standard=cnyCents(standardCny),minimum=cnyCents(minimumCny);
 if(minimum>standard)throw Error('最低报价不能高于标准报价');
 const text=String(rate);
 if(!/^\d{1,6}(?:\.\d{1,16})?$/.test(text)||financialRateIssue('IDR',1/Number(text)))throw Error('人民币兑印尼盾汇率无效');
 const [units,fraction='']=text.split('.'),numerator=BigInt(units+fraction);
 const divisor=10000n*10n**BigInt(fraction.length);
 const price=cents=>{
  const rounded=(BigInt(cents)*numerator+divisor/2n)/divisor*100n;
  if(rounded<=0n||rounded>1000000000000n)throw Error('百位取整后报价超出有效范围，请核对人民币价格');
  return Number(rounded);
 };
 return {standardPrice:price(standard),minimumPrice:price(minimum)};
}

// Manual IDR cost-plus pricing keeps its original upward rounding.
export function markedPrice(costMinor,markupBp,rounding=100){
 if(!Number.isSafeInteger(costMinor)||costMinor<=0||!Number.isSafeInteger(markupBp)||markupBp<0||!Number.isSafeInteger(rounding)||rounding<=0){throw new Error('成本或加成率超出允许范围');};
 const numerator=BigInt(costMinor)*(10000n+BigInt(markupBp)),step=1000000n*BigInt(rounding);
 return Number((numerator+step-1n)/step)*rounding;
}

// Only offer variants with a shared style, series and size. Non-standard
// codes remain individually editable and are never inferred from a name.
export function wholesaleVariantKey({sku,product_series}){
 const match=/^(.+?)-([A-Za-z]+)-(XXXS|XXS|XS|S|M|L|XL|XXL|XXXL|F|FREE|MINI|XS-SJ)$/i.exec(sku);
 if(!match||!product_series||product_series==='待归类')return null;
 return JSON.stringify([product_series,match[1],match[3]]);
}
