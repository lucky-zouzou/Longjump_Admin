import {FINANCE_CURRENCIES} from './finance-rate-validation.mjs';
import {qianyiSkuMatcher} from './qianyi-matching.mjs';

const code=value=>typeof value==='string'?value.trim():'';
const positiveInt=n=>Number.isSafeInteger(n)&&n>0;

// The reviewed lots already contain allocated CNY cents for the sold units.
// Only these four components belong here. Platform fees and shop expenses
// have their own evidence and must not be counted again.
function landedAmount(sale,lines){
 if(!Array.isArray(lines)||!lines.length)return null;
 let qty=0,total=0;
 for(const line of lines){
  if(!positiveInt(line?.qty)||line.salesRecordId!==sale.id||line.sku!==sale.sku)return null;
  qty+=line.qty;
  for(const key of ['product','sea','tax','inbound']){
   const value=line.costs?.[key];
   if(!Number.isSafeInteger(value)||value<0)return null;
   total+=value;
  }
 }
 return qty===sale.qty&&Number.isSafeInteger(total)?total:null;
}

// QERP product fields: https://open.qianyierp.com/zh-CN/erp/sku.html
// Qianyi purchaseCost is an original-currency unit price. Multiply before
// rounding the line to cents, without losing half a cent to binary floats.
function purchaseAmount(unit,qty){
 const raw=typeof unit==='number'?String(unit):code(unit);
 if(raw.length>32||!/^\d+(?:\.\d{1,4}0*)?$/.test(raw))return null;
 const [whole,part='']=raw.split('.');
 const scaled=BigInt(whole)*10000n+BigInt(part.slice(0,4).padEnd(4,'0'));
 const cents=Number((scaled*BigInt(qty)+50n)/100n);
 return positiveInt(cents)?cents:null;
}

export function productCostRows({sales,products,landed,syncedAt}){
 const bySku=new Map();
 for(const product of products||[]){
  const sku=code(product?.sku);
  if(sku)bySku.set(sku,bySku.has(sku)?null:product);
 }
 const match=qianyiSkuMatcher(Array.from(bySku.keys(),sku=>({sku})));
 const synced=typeof syncedAt==='string'&&Number.isFinite(Date.parse(syncedAt));
 return sales.map(sale=>{
  const {date,site,channel,sku,qty,reference}=sale;
  const row={date,to:date,site,channel,sku,qty,reference};
  const missing=(issue,currency='')=>({...row,source:'商品成本待核',basis:'missing',currency,amountMinor:null,issue});
  if(!code(sku)||!positiveInt(qty))return missing('销售 SKU 或件数无效');
  const actual=landedAmount(sale,landed?.get(sale.id));
  if(actual!=null)return {...row,source:'财务复核到岸成本 · 商品、海运、税费及入仓',basis:'confirmed',currency:'CNY',amountMinor:actual,issue:''};

  if(!synced)return missing('缺少千易商品同步记录');
  const hit=match(sku);
  if(!hit.sku&&hit.method==='missing')return missing('千易商品档案未匹配该 SKU');
  const p=bySku.get(hit.sku);
  if(!p)return missing('千易 SKU 重复或大小写匹配不唯一');
  if(p.enable!==1&&p.enable!=='1')return missing('千易商品已禁用或状态待核');
  if(p.type!=null&&p.type!=='SINGLE')return missing('非单品 SKU，需核对实际出库成本');
  const currency=code(p.purchaseCostUnit).toUpperCase();
  if(!Object.hasOwn(FINANCE_CURRENCIES,currency))return missing('千易采购成本币种缺失或暂不支持');
  const amountMinor=purchaseAmount(p.purchaseCost,qty);
  if(amountMinor==null)return missing('千易采购成本缺失、非正数或金额精度异常',currency);
  return {...row,source:'千易商品档案 · 最新采购单价估算',basis:'reference',currency,amountMinor,issue:''};
 });
}
