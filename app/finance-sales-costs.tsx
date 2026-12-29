'use client';
import {useState} from 'react';
import StoreCostStatements from './store-cost-statements';
import './operating-finance.css';
import './finance-sales-costs.css';

const labels={product:'商品成本',platform:'平台费用',warehouse:'仓储费用',ads:'广告消耗'};
const methods={
 product:'按发货日统计，优先使用财务复核的到岸成本。其余按千易最新采购单价乘发货件数估算，仅供参考。',
 platform:'按结算日或完整账期统计，跨月结算单按账期结束月折算。千易参考仅含已识别的佣金、交易服务费等明确费用。财务已核结算单含履约费。',
 warehouse:'按财务复核的店铺账单统计。已计入平台结算的履约费请勿重复登记。',
 ads:'按财务复核的广告实际消耗统计，充值和付款不计入消耗。'
};
const basisLabel={confirmed:'财务已核',reference:'千易参考',missing:'待核实'};
type Kind=keyof typeof labels;
type CostRow={
 date:string;to:string;site:string;channel:string;shop:string;sku:string;qty:number|null;
 reference:string;source:string;basis:keyof typeof basisLabel;currency:string;amountMinor:number|null;
 rate:number|null;cnyMinor:number|null;issue:string;rateMonth:string;
};
type Cost={
 knownCnyMinor:number|null;confirmedCnyMinor:number|null;referenceCnyMinor:number|null;
 missingAmountCount:number;missingRateCount:number;complete:boolean;available:boolean;rows:CostRow[];syncedAt:string|null;
};
type Costs=Partial<Record<Kind,Cost>>|null|undefined;
type Period={month:string;from:string;to:string;closed:boolean};
type Props={costs:Costs;periods:Period[];closed:boolean;partiallyClosed:boolean;generatedAt:string;onChanged:()=>void};
const kinds=Object.keys(labels) as Kind[];
const currency=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const money=(value:number|null|undefined)=>value==null?'—':currency.format(value/100);
const cny=(value:number|null|undefined)=>value==null?'—':'¥'+money(value);
const yuan=(value:number|null|undefined)=>value==null?'':value/100;
const stamp=(at?:string|null)=>at&&Number.isFinite(Date.parse(at))?new Date(Date.parse(at)+8*3600000).toISOString().slice(0,16).replace('T',' '):'';
const scope='仅 TikTok 和 Shopee。各项按已知人民币金额列示，缺失数据不计为零，不据此推算公司利润。';
function quality(item:Cost|undefined,frozen:boolean){
 if(!item||!item.available){
  const why=frozen?'旧快照缺失':'来源未提供';
  return item?.knownCnyMinor==null?why:'部分已知，'+why;
 }
 if(item.knownCnyMinor==null)return '待核实';
 if(!item.complete&&item.referenceCnyMinor!=null&&!item.missingAmountCount&&!item.missingRateCount)
  return item.confirmedCnyMinor==null?'仅千易参考':'含千易参考';
 return item.complete?'':'部分已知';
}
// A priced reference carries the component description in the same field
// as missing inputs. Keep that description without flagging it as a gap.
const referenceNote=(r:CostRow)=>r.basis==='reference'&&r.cnyMinor!=null?r.issue:'';
function issue(r:CostRow){
 if(referenceNote(r))return '';
 if(r.issue)return r.issue;
 if(r.basis==='missing'||r.amountMinor==null)return '金额待核';
 if(r.cnyMinor==null)return r.rate==null?'缺财务汇率':'折算待核';
 return '';
}

export function appendCostSheets(add:(name:string,values:unknown[][])=>void,costs:Costs,frozen:boolean){
 const summary:unknown[][]=[['统计范围',scope],['项目','已知金额（CNY）','财务已核（CNY）','千易参考（CNY）','数据状态','缺金额条数','缺汇率条数','来源同步时间（北京）','口径']];
 const rows:unknown[][]=[['项目','开始日期','截止日期','站点','渠道','店铺','SKU','数量','数据来源','依据','核对状态','原币','原币金额','汇率月份','核定汇率','人民币金额','异常','参考说明']];
 for(const kind of kinds){
  const item=costs?.[kind];
  summary.push([labels[kind],yuan(item?.knownCnyMinor),yuan(item?.confirmedCnyMinor),yuan(item?.referenceCnyMinor),
   quality(item,frozen)||'完整',item?.missingAmountCount??'',item?.missingRateCount??'',stamp(item?.syncedAt),methods[kind]]);
  for(const r of item?.rows??[]){
   rows.push([labels[kind],r.date,r.to||r.date,r.site,r.channel,r.shop,r.sku,r.qty??'',r.source,r.reference,
    basisLabel[r.basis],r.currency,yuan(r.amountMinor),r.rateMonth,r.rate??'',yuan(r.cnyMinor),issue(r),referenceNote(r)]);
  }
 }
 add('店铺费用汇总',summary);
 add('店铺费用来源',rows);
}

function CostDetails({kind,item,frozen}:{kind:Kind;item?:Cost;frozen:boolean}){
 const [query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[page,setPage]=useState(0);
 const needle=query.trim().toLowerCase();
 const rows=(item?.rows??[]).filter(r=>
  (filter==='all'||(filter==='issues'?!!issue(r):r.basis===filter))&&
  (!needle||[r.date,r.to,r.site,r.channel,r.shop,r.sku,r.reference,r.source,issue(r)].join(' ').toLowerCase().includes(needle)));
 const pages=Math.max(1,Math.ceil(rows.length/20)),index=Math.min(pages-1,page);
 const empty=item?.rows?.length?'无符合条件的费用来源。':
  !item?.available&&frozen?'旧快照未保存这项费用明细。':'本期暂无来源明细，不能据此认定费用为零。';
 return <div className="fsc-details" role="region" aria-label={labels[kind]+'来源明细'}>
  <p><strong>{labels[kind]}来源明细</strong> {methods[kind]}</p>
  <div className="fs-filter">
   <input className="fs-search" aria-label="搜索费用来源" placeholder="搜索店铺、SKU、日期或单号" value={query}
    onChange={e=>{setQuery(e.target.value);setPage(0);}}/>
   <label>核对状态<select aria-label="核对状态" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}>
    <option value="all">全部来源</option><option value="issues">仅看异常</option>
    <option value="confirmed">财务已核</option>
    {(kind==='product'||kind==='platform')&&<option value="reference">千易参考</option>}
   </select></label>
   <span aria-live="polite">{rows.length} 条记录</span>
  </div>
  {!rows.length?<p className="fs-empty">{empty}</p>:<div className="fs-table">
   <table><thead><tr><th>日期 / 站点</th><th>店铺 / SKU</th><th>数据来源 / 依据</th>
    <th className="fs-number">原币金额</th><th className="fs-number">折合人民币</th><th>核对状态 / 异常</th>
   </tr></thead><tbody>{rows.slice(index*20,index*20+20).map((r,i)=><tr key={i}>
    <td data-label="日期 / 站点">{r.date||'日期待核'}{r.to&&r.to!==r.date?' 至 '+r.to:''}<small>{r.site} {r.channel}</small></td>
    <td data-label="店铺 / SKU"><strong>{r.shop||r.sku||'—'}</strong><small>{r.shop&&r.sku}{r.qty!=null?' '+r.qty.toLocaleString('zh-CN')+' 件':''}</small></td>
    <td data-label="来源 / 依据">{r.source||'—'}<small>{r.reference||'—'}</small>{referenceNote(r)&&<small>{referenceNote(r)}</small>}</td>
    <td data-label="原币金额" className="fs-number">{money(r.amountMinor)} {r.currency}</td>
    <td data-label="折合人民币" className="fs-number"><strong>{cny(r.cnyMinor)}</strong>
     {r.rate!=null&&<small>{r.rateMonth}，1 {r.currency} = {r.rate} CNY</small>}</td>
    <td data-label="核对状态">{basisLabel[r.basis]}{issue(r)&&<small className="fsc-alert">{issue(r)}</small>}</td>
   </tr>)}</tbody></table>
  </div>}
  {pages>1&&<div className="fs-pagination">
   <span>{index+1} / {pages} 页</span>
   <button className="btn" disabled={!index} onClick={()=>setPage(index-1)}>上一页</button>
   <button className="btn" disabled={index===pages-1} onClick={()=>setPage(index+1)}>下一页</button>
  </div>}
 </div>;
}

function CostEntry({periods,generatedAt,onChanged}:Pick<Props,'periods'|'generatedAt'|'onChanged'>){
 const yesterday=Number.isFinite(Date.parse(generatedAt))?new Date(Date.parse(generatedAt)+8*3600000-86400000).toISOString().slice(0,10):'';
 const open=periods.filter(p=>p.closed===false&&p.from<=yesterday&&p.from<=p.to&&p.from.slice(0,7)===p.month&&p.to.slice(0,7)===p.month)
  .map(p=>({...p,to:p.to>yesterday?yesterday:p.to}));
 const [active,setActive]=useState('');
 const selected=open.find(p=>p.month===active);
 return <div className="fsc-entry">
  <div className="fsc-months">
   <strong>仓储与广告费用登记、复核</strong>
   {open.length===0?<span>当前范围没有可登记的完整日。</span>:open.map(p=>
    <button type="button" className="btn" key={p.month} aria-expanded={active===p.month}
     onClick={()=>setActive(active===p.month?'':p.month)}>{active===p.month?'收起':'展开'} {p.from} 至 {p.to}</button>)}
  </div>
  {selected&&<div className="of-detail">
   <p>只登记已结束的完整日。平台已代扣并计入结算的履约费请勿重复登记为仓储费用。</p>
   <StoreCostStatements key={selected.from+selected.to} from={selected.from} to={selected.to} onChanged={onChanged}/>
  </div>}
 </div>;
}

export default function FinanceSalesCosts({costs,periods,closed,partiallyClosed,generatedAt,onChanged}:Props){
 const [active,setActive]=useState<Kind|null>(null);
 const frozen=closed||partiallyClosed;
 return <section className="fs-section fsc" aria-label="线上店铺费用">
  <div className="fs-section-title"><div><h2>线上店铺费用</h2><p>{scope} 点击项目查看明细。</p></div>
   <span>来源同步时间按北京时间显示</span></div>
  <div className="fsc-grid">
   {kinds.map(kind=>{
    const item=costs?.[kind],state=quality(item,frozen),sync=stamp(item?.syncedAt);
    const gaps=[state==='待核实'?'':state,item?.missingAmountCount?'缺金额 '+item.missingAmountCount+' 条':'',item?.missingRateCount?'缺汇率 '+item.missingRateCount+' 条':''].filter(Boolean);
    return <button type="button" key={kind} className="fsc-item" aria-expanded={kind===active}
     onClick={()=>setActive(kind===active?null:kind)}>
     <span className="fsc-name">{labels[kind]}<span aria-hidden="true">{active===kind?'−':'＋'}</span></span>
     <strong>{item?.knownCnyMinor==null?'待核实':cny(item.knownCnyMinor)}</strong>
     <span>财务已核 <b>{cny(item?.confirmedCnyMinor)}</b>{kind==='platform'&&item?.confirmedCnyMinor!=null?'（含履约费）':''}</span>
     {(kind==='platform'||kind==='product')&&<span>千易参考 <b>{cny(item?.referenceCnyMinor)}</b></span>}
     {gaps.length>0&&<span className="fsc-alert">{gaps.join('，')}</span>}
     {(kind==='product'||kind==='platform')&&<small>{sync?'千易同步于 '+sync:'未提供千易同步时间'}</small>}
     {(kind==='warehouse'||kind==='ads')&&<small>{kind==='ads'?'仅计实际消耗，不含充值':'按店铺费用单的账期统计'}</small>}
    </button>;
   })}
  </div>
  {active&&<CostDetails key={active} kind={active} item={costs?.[active]} frozen={frozen}/>}
  {!closed&&<CostEntry periods={periods||[]} generatedAt={generatedAt} onChanged={onChanged}/>}
 </section>;
}
