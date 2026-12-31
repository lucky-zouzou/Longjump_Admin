// Drafts only. The existing sales-targets endpoint checks permissions and writes the final rows.
import {allocate} from './cost-profit-model.mjs';

export const eligibleShop=s=>!!s.ownerId&&!s.readOnly&&!s.assignmentConflict&&!s.historical&&!s.previousTarget&&!s.targetHandoverPending;
export function targetUnits(key,value){
 const quantity=key==='quantity';
 const pattern=quantity?/^\d+$/:/^(0|[1-9]\d*)(\.\d{1,2})?$/;
 if(!pattern.test(String(value??''))||Number(value)>(quantity?1e9:1e10))return null;
 return Math.round(Number(value)*(quantity?1:100));
}

// A handover may leave several sales segments for one store. A partial segment
// must never stand in for its entire month's sales when calculating weights.
export function salesWeightIssue(shops,allShops,fxStatus){
 if(fxStatus!=='fresh')return '参考汇率尚未更新';
 if(shops.some(s=>allShops.filter(v=>v.shopId===s.shopId).length!==1))return '有店铺当月发生交接或归属待核实';
 if(shops.some(s=>!s.revenueComplete||s.reviews?.length||!s.expectedDays||s.completeDays!==s.expectedDays||s.expectedDays!==s.window?.expectedDays))return '有店铺日报不完整或待复核';
 if(shops.some(s=>!Number.isFinite(s.revenueCny)||s.revenueCny<=0||s.revenueCny>1e12))return '有店铺缺少有效的正销售额';
 return '';
}

export function distributeShopTargets(shops,values,method,allShops,fxStatus){
 if(!shops.length||shops.length>100)throw Error('请选择 1 至 100 家待下达店铺。');
 if(new Set(shops.map(s=>s.shopId)).size!==shops.length||shops.some(s=>!s.shopId||s.target||!eligibleShop(s)))throw Error('只能拆分给未下达且归属明确的店铺，每店一次。');
 if(!['equal','sales'].includes(method))throw Error('请选择拆分方式。');
 if(method==='sales'){
  const issue=salesWeightIssue(shops,allShops,fxStatus);
  if(issue)throw Error(issue+'，可均分或逐店填写。');
 }
 const revenue=targetUnits('revenueCny',values.revenueCny),qty=targetUnits('quantity',values.quantity),budget=targetUnits('budgetCny',values.budgetCny);
 if([revenue,qty,budget].includes(null))throw Error('请填齐三项目标，金额最多两位小数，销量为整数，没有预算请填 0。');
 if(!revenue&&!qty&&!budget)throw Error('三项可分配额度均为 0，请逐店核对。');
 // Stable ordering makes the largest-remainder tie-break independent of filters and display order.
 const sorted=shops.slice().sort((a,b)=>a.shopId<b.shopId?-1:1);
 const weights=sorted.map(s=>method==='sales'?s.revenueCny:1);
 const sales=allocate(revenue,weights),units=allocate(qty,weights),ads=allocate(budget,weights);
 if(sorted.some((_,i)=>!sales[i]&&!units[i]&&!ads[i]))throw Error('拆分后部分店铺的三项目标均为 0，请调整总额或逐店填写。');
 return Object.fromEntries(sorted.map((s,i)=>[s.shopId,{revenueCny:String(sales[i]/100),quantity:String(units[i]),budgetCny:String(ads[i]/100)}]));
}
