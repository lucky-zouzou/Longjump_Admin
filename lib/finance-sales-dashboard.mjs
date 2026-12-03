import {financeAccess,ledgerDocuments,ledgerBalances,latestDocuments} from './finance-ledger.mjs';
import {financeClock,financialRates} from './finance-periods.mjs';
import {financeSalesEvidence} from './finance-sales-evidence.mjs';
import {domesticFinancialSummary} from './domestic-distribution.mjs';
import {loadWholesaleExportSnapshot} from './wholesale-export.mjs';
import {monthlyReconciliation} from './wholesale-finance.mjs';
import {wholesaleBankSnapshot} from './finance-bank-snapshot.mjs';
import {marketingSampleCostSummary} from './marketing-samples.mjs';

const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const minor=v=>v==null?null:Math.round(Number(v)*100);
const sum=(rs,key)=>rs.reduce((n,r)=>n+Number(r[key]||0),0);
export const financeSalesToday=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const clock=async db=>(await financeClock(db))+':'+((await db.prepare("SELECT version FROM creator_clock WHERE id='global'").first())?.version||0);
export function financeSalesMoney(entries,rates){
 const converted=entries.map(r=>{const rate=r.currency==='CNY'?1:Number(rates[r.currency]?.rate);return {...r,rate:Number.isFinite(rate)&&rate>0?rate:null,cnyMinor:r.amountMinor==null||!Number.isFinite(rate)||rate<=0?null:Math.round(r.amountMinor*rate)};});
 const known=converted.filter(r=>r.cnyMinor!=null);
 const currencies=[...new Set(converted.map(r=>r.currency))].map(currency=>{const rs=converted.filter(r=>r.currency===currency),amounts=rs.filter(r=>r.amountMinor!=null);return {currency,amountMinor:amounts.length?sum(amounts,'amountMinor'):null};});
 return {rows:converted,knownCnyMinor:known.length?sum(known,'cnyMinor'):null,currencies,missingRateCount:converted.filter(r=>r.amountMinor!=null&&r.cnyMinor==null).length,missingAmountCount:sum(converted,'missingAmountCount'),entryCount:entries.length};
}
export function assembleFinanceSales(source,{month,cutoff,closed=false,snapshotAt=null}={}){
 const {rates={},domestic,offline,bank,sampleCosts,financeActivity,balances,evidence}=source;
 const from=month+'-01',financeHref='/?page=cost-profit&view=finance&month='+month;
 const online=evidence?.online??(source.salesDays?source.salesDays.filter(r=>['TikTok','Shopee'].includes(r.channel)).map((r,i)=>({id:'archived-'+i,date:r.date,site:r.site,channel:r.channel,currency:r.currency,qty:r.qty,amountMinor:minor(r.revenue),missingAmountCount:r.revenueMissing||0,reference:'关账日报汇总',archivedAggregate:true})):null);
 const salesRows=(online||[]).map(r=>({...r,id:'online:'+r.id+':'+r.currency,business:'online',counterparty:r.site+' / '+r.channel,source:'销售日报',href:financeHref}));
 for(const r of domestic?.rows||[]){const consignment=r.settlementMode==='consignment',amountMinor=consignment?r.period.consignmentSoldMinor:r.period.shippedMinor,qty=consignment?r.period.consignmentSoldQty:r.period.shippedQty;if(!qty&&!amountMinor)continue;
  salesRows.push({id:'domestic:'+r.id,business:'domestic',site:'中国',channel:'国内线下',date:month,reference:r.orderNo,counterparty:r.customerName,qty,amountMinor,currency:'CNY',missingAmountCount:0,source:consignment?'寄售实际售出':'工厂实际发货',href:'/?page=domestic-distribution&entity='+encodeURIComponent(r.id)});
 }
 for(const r of offline?.rows||[]){if(!r.netSoldQty&&!r.netSales&&!r.returnAmount)continue;salesRows.push({id:'offline:'+r.id,business:'offline',site:'印尼',channel:'印尼线下',date:month,reference:r.orderNo,counterparty:r.customerName,qty:r.netSoldQty,amountMinor:minor(r.netSales),currency:'IDR',missingAmountCount:0,source:'实际销售减验收退货',href:'/?page=wholesale&entity='+encodeURIComponent(r.id)});}
 const sales=financeSalesMoney(salesRows,rates);
 const channels=[['online','线上店铺','TikTok / Shopee 日报已填报销售额',online!==null],['domestic','国内线下','普通订单按发货，寄售按实际售出',!!domestic],['offline','印尼线下','实际发货 / 寄售售出，扣除验收退货',!!offline]].map(([key,label,method,available])=>{const rs=salesRows.filter(r=>r.business===key);return {key,label,method,available,qty:sum(rs,'qty'),...financeSalesMoney(rs,rates)};});
 const cashRows=(financeActivity||[]).filter(d=>d.kind==='platform_receipt').map(d=>({id:d.id,site:d.site,channel:d.channel,reference:d.business_key,date:d.business_date,currency:d.currency,amountMinor:d.amount_minor*(d.data.effect===-1?-1:1),source:'平台银行到账（含冲正）',href:financeHref}));
 for(const e of bank?.cash||[])cashRows.push({id:'bank:'+e.sourceId,date:e.date,site:'印尼',channel:'印尼线下',reference:e.reference,currency:'IDR',amountMinor:minor(e.received-e.refunded),source:'银行净收款（不重复计核销）',href:'/?page=wholesale'});
 if(domestic)cashRows.push({id:'domestic-cash',date:month,site:'中国',channel:'国内线下',reference:month+' 国内客户资金',currency:'CNY',amountMinor:domestic.period.netCashMinor,source:'银行收款减退款与冲正',href:'/?page=domestic-distribution&view=bank'});
 const receivableRows=(balances||[]).filter(d=>d.kind==='platform_settlement'&&d.remaining>0).map(d=>({id:d.id,site:d.site,channel:d.channel,reference:d.business_key,currency:d.currency,amountMinor:d.remaining,source:'平台结算待到账',href:financeHref}));
 for(const r of domestic?.rows||[])if(r.receivableMinor>0)receivableRows.push({id:r.id,site:'中国',channel:'国内线下',reference:r.orderNo,counterparty:r.customerName,currency:'CNY',amountMinor:r.receivableMinor,source:'已发 / 已售未核销',href:'/?page=domestic-distribution&entity='+encodeURIComponent(r.id)});
 for(const r of offline?.rows||[])if(r.closingReceivable>0)receivableRows.push({id:r.id,site:'印尼',channel:'印尼线下',reference:r.orderNo,counterparty:r.customerName,currency:'IDR',amountMinor:minor(r.closingReceivable),source:'已售未核销',href:'/?page=wholesale&entity='+encodeURIComponent(r.id)});
 const creators=(evidence?.creators||[]).map(r=>({...r,href:'/?page=creators&entity='+encodeURIComponent(r.creatorId),...financeSalesMoney([{currency:r.currency,amountMinor:r.verified?r.amountMinor:null}],rates).rows[0]}));
 const sampleRows=(sampleCosts?.lines||[]).map(r=>({...r,amountMinor:r.amount_minor,source:r.kind==='sample'?'样品成本':'寄样运费',reference:r.order_no,href:'/?page=marketing-samples&entity='+encodeURIComponent(r.order_id)}));
 const availability={online:online!==null,domestic:!!domestic,offline:!!offline,cash:financeActivity!=null&&bank!=null&&domestic!=null,receivables:balances!=null&&domestic!=null&&offline!=null,samples:sampleCosts!=null,creators:evidence?.creators!=null};
 return {month,from,cutoff,closed,snapshotAt,generatedAt:new Date().toISOString(),rates,availability,channels,sales,cash:financeSalesMoney(cashRows,rates),receivables:financeSalesMoney(receivableRows,rates),
  samples:{...financeSalesMoney(sampleRows,rates),shipmentCount:sampleCosts?.shipmentCount??null,pending:sampleCosts?.pending||[],totals:sampleCosts?.totals||null,allocations:sampleCosts?.allocations||null},creators,
  missingDates:evidence?.missingDates??source.quality?.missingScopeDates??null,
  notes:['销售仅汇总已接入台账，不等于公司净利润或已到账。线上日报保留导入口径；退款以平台结算核对，不再次扣减同一笔退款。','普通线下按实际发货，寄售按确认售出；合同金额、预收款和未售寄售库存不计销售。','免费寄样不产生销售或应收。BD累计净收入是合作核算参考，可能已含于店铺销售，不能再次相加。','使用所选月份财务核定汇率；缺金额或汇率显示待核。已关账月份读取封存值，旧快照缺失部分不会用当前数据填补。']};
}
export async function readFinanceSales(db,actor,q={}){
 await financeAccess(db,actor);
 const today=financeSalesToday(),month=q.month||today.slice(0,7);
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month>today.slice(0,7))fail('请选择当前或过去的有效月份');
 const end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10),cutoff=end<today?end:today;
 const version=await clock(db),period=await db.prepare('SELECT status,snapshot_json,created_at FROM finance_period_events WHERE month=? ORDER BY revision DESC LIMIT 1').bind(month).first();
 let source;
 if(period?.status==='closed'){const snapshot=JSON.parse(period.snapshot_json);source={...snapshot,evidence:snapshot.financeSalesEvidence};}
 else{
  const [rates,domestic,wholesale,sampleCosts,all,evidence]=await Promise.all([financialRates(db,month),domesticFinancialSummary(db,{month}),loadWholesaleExportSnapshot(db,actor),marketingSampleCostSummary(db,{from:month+'-01',to:cutoff}),ledgerDocuments(db),financeSalesEvidence(db,month+'-01',cutoff)]);
  const eligible=all.filter(d=>d.business_date<=cutoff),docs=latestDocuments(eligible).filter(d=>d.status==='active');
  source={rates,domestic,sampleCosts,evidence,offline:monthlyReconciliation(wholesale.orders,month,cutoff),bank:wholesaleBankSnapshot(wholesale,month,cutoff),financeActivity:docs.filter(d=>d.business_date>=month+'-01'),balances:ledgerBalances(eligible)};
 }
 if(await clock(db)!==version)fail('读取期间销售或财务数据变化，请刷新后重试',409);
 return {...assembleFinanceSales(source,{month,cutoff:period?.status==='closed'?(source.domestic?.cutoff||source.offline?.cutoff||cutoff):cutoff,closed:period?.status==='closed',snapshotAt:period?.status==='closed'?period.created_at:null}),version};
}
