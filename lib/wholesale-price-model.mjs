// Integer minor units and basis points prevent floating point underpricing.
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
