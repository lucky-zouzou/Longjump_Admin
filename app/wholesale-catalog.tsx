"use client";
import SkuLabel from './sku-label';
import {orderStockLimit,orderOffsiteLimit,orderWarehouseLimit} from './wholesale-order-limits.mjs';
import QuoteTools from './wholesale-quote';
import {canQuote, changeQuoteSelection} from '../lib/wholesale-quote.mjs';

import {useEffect,useRef,useState} from 'react';
import {useWholesaleLanguage} from './wholesale-language';
import {useDirtyGuard} from './workspace-hooks';
import {hasPermission} from '../lib/permissions.mjs';
import WholesaleFxBulk from './wholesale-fx-bulk';
import {variantCostComparison,convertCnyQuote,markedPrice} from '../lib/wholesale-price-model.mjs';
// Permission-scoped wholesale API rows; cost fields are sent only to admin/finance.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row=Record<string,any>;
type Mutate=(action:string,payload:Row)=>Promise<boolean>;
const today=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
const validDefault=()=>new Date(Date.now()+30*86400000+7*3600000).toISOString().slice(0,10);
const statusNames:Record<string,string>={published:'报价有效',unpriced:'待核价',withdrawn:'报价已停用',expired:'报价已过期',pending:'待审批',approved:'已批准',rejected:'已驳回'};
// Jakarta is UTC+7, so its hourly boundaries coincide with UTC even on a phone abroad.
const hourMs=3600000;
const hourStart=()=>Math.floor(Date.now()/hourMs)*hourMs;
function useQuoteHour(){
 const [hour,setHour]=useState(hourStart);
 useEffect(()=>{
  const refresh=()=>setHour(hourStart());
  const timer=window.setTimeout(refresh,hour+hourMs-Date.now()+50);
  document.addEventListener('visibilitychange',refresh);
  return ()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',refresh);};
 },[hour]);
 return hour;
}
function priceStatus(p:Row,date:string){
 if(canQuote(p,date))return 'published';
 if(p.price.status==='withdrawn')return 'withdrawn';
 if(p.price.status==='expired'||(p.price.validUntil&&p.price.validUntil<date&&!p.price.longTerm))return 'expired';
 return p.price.status==='unpriced'?'unpriced':'incomplete';
}
type PricingLine={id:string;orderNo:string;qty:number;unitPrice:number};
// Join only visible, pending order lines supplied by the wholesale API. Special-price
// requests are distinct and must never be inferred from the product's demand flag.
function pricingLines(orders:Row[]){
 const bySku=new Map<string,PricingLine[]>();
 for(const order of orders){
  if(order.status!=='pending'||!order.pendingPriceSkus?.length)continue;
  const missing=new Set<string>(order.pendingPriceSkus);
  for(const item of order.items){
   if(!missing.has(item.sku))continue;
   const lines=bySku.get(item.sku)??[];
   lines.push({id:order.id,orderNo:order.order_no,qty:item.qty,unitPrice:item.unit_price});
   bySku.set(item.sku,lines);
  }
 }
 return bySku;
}
function PricingOrders({lines,editing=false}:{lines:PricingLine[];editing?:boolean}){
 const {language,fmt,money}=useWholesaleLanguage();
 const id=language==='id';
 const render=(line:PricingLine)=><small key={line.id} style={{display:'block',overflowWrap:'anywhere',whiteSpace:'normal'}}>
  <a href={'/?'+new URLSearchParams({page:'wholesale',view:'orders',entity:line.id})} target="_blank" rel="noopener noreferrer">{line.orderNo} ↗</a>
  {' · '}{fmt(line.qty)} {id?'unit':'件'} · {id?'Usulan per unit':'拟成交单价'} {Number.isSafeInteger(line.unitPrice)&&line.unitPrice>0?money(line.unitPrice):'—'}
 </small>;
 return <div className={editing?'wh-catalog-price-review':''}>
  {editing&&<strong>{id?'Pesanan menunggu harga':'待核价原单'}</strong>}
  {render(lines[0])}
  {lines.length>1&&<details>
   <summary style={{cursor:'pointer'}}>{id?'Pesanan lainnya':'其他原单'} · {fmt(lines.length-1)}</summary>
   {lines.slice(1).map(render)}
  </details>}
  {editing&&<small>{id?'Harga katalog akan ditautkan ke pesanan ini. Harga usulan tetap dan pesanan masih perlu ditinjau.':'发布后自动关联原单，保留销售拟成交单价，订单仍需审核。'}</small>}
 </div>;
}
function CatalogPrice({price,status,manager,base,issue,lines}:{price:Row;status:string;manager:boolean;base?:Row;issue?:boolean;lines?:PricingLine[]}){
 const {t,money}=useWholesaleLanguage();
 const valid=status==='published';
 const until=valid&&price.longTerm?t('长期有效'):(valid||status==='expired')?price.validUntil:null;
 const reason=status==='unpriced'?t('尚未发布批发价'):status==='incomplete'?t('待核价'):t(statusNames[status]);
 return <>
  <td className="wh-catalog-price">
   {valid?<div className="wh-price-values">
    <div><span className="wh-price-mobile">{t('标准批发价')}</span><strong>{money(price.standardPrice)}</strong></div>
    <small>{t('最低报价')} <span>{Number.isSafeInteger(price.minimumPrice)&&price.minimumPrice>0?money(price.minimumPrice):t('待核实')}</span></small>
   </div>:<>
    <strong className="wh-price-reason">{reason}</strong>
    {manager&&lines&&<PricingOrders lines={lines}/>}
    {!manager&&<small>{t('请联系财务核价')}</small>}
   </>}
   {manager&&valid&&base&&<small className={issue?'wh-warning':''}>{t(issue?'换算异常，沿用原价':'随汇率更新')} · CNY {base.standardCny} / {base.minimumCny}</small>}
   {manager&&valid&&!base&&<small className="wh-fx-fixed-tag" title={t('固定价 · 不随汇率更新')}>{t('固定印尼盾')}</small>}
   {until&&<span className="wh-price-mobile wh-price-date">{valid&&!price.longTerm?t('有效至 {0}',[until]):until}</span>}
  </td>
  <td className="wh-catalog-validity">{until||'—'}{price.version>0&&<small>v{price.version}</small>}</td>
 </>;
}
function Field({label,children}:{label:string;children:React.ReactNode}){const {t}=useWholesaleLanguage();return <label className="wh-field"><span>{t(label)}</span>{children}</label>;}
export default function WholesaleCatalog({data,busy,mutate,startOrder,initialSku=''}:{initialSku?:string;data:Row;busy:boolean;mutate:Mutate;startOrder:(seed:Row)=>void}){
 const {language,t,money,fmt,stamp}=useWholesaleLanguage(),c=data.catalog,hour=useQuoteHour();
 const date=new Date(hour+7*hourMs).toISOString().slice(0,10);
 const task=initialSku==='@pricing'&&c?.canManage;
 const [search,setSearch]=useState(task?'':initialSku),[filter,setFilter]=useState('all'),[page,setPage]=useState(0),
 [scope,setScope]=useState(task?'needs':initialSku||!c?.products.some((p:Row)=>p.active)?'all':'active'),[editor,setEditor]=useState<Row|null>(null),[requestSku,setRequestSku]=useState(''),[review,setReview]=useState<Row|null>(null);
 const leave=useDirtyGuard(false),target=useRef<HTMLDivElement>(null);
 const catalogList=useRef<HTMLDivElement>(null),editSession=useRef(0);
 const [selected,setSelected]=useState(()=>new Map<string,number>()),[exporting,setExporting]=useState(false);
 useEffect(()=>{if(editor||requestSku||review)target.current?.scrollIntoView({block:'start',behavior:'smooth'});},[editor,requestSku,review]);
 if(!c)return null;
 const effective=Date.parse(c.fx?.effectiveAt);
 const fx=c.canManage&&c.fx?.day===date&&effective>=hour&&effective<hour+hourMs?c.fx:null;
 const linked=c.canManage?c.products.filter((p:Row)=>p.fxBase&&canQuote(p,date)).length:0;
 const canCreate=hasPermission(data.actor.role,'wholesale.create');
 const updateQuote=(next:Map<string,number>)=>{
   setSelected(next);
   if(!next.size&&scope==='selected'){setScope('active');setPage(0);setSearch('');setFilter('all');}
 };
 const changeSelection=(rows:Row[],checked:boolean)=>updateQuote(changeQuoteSelection(selected,rows,checked,date));
 const pending=c.canManage?pricingLines(data.orders??[]):new Map<string,PricingLine[]>();
 const waiting=(p:Row)=>pending.has(p.sku)&&!canQuote(p,date);
 const needs=(p:Row)=>p.needsPricing||waiting(p);
 const orderSkuCount=c.products.filter(waiting).length;
 const activeCount=c.products.filter((p:Row)=>p.active).length,needsCount=c.products.filter(needs).length;
 const segments:[string,string,number][]=[['active',t('批发目录'),activeCount]];
 if(c.canManage){
  if(orderSkuCount||scope==='orders')segments.push(['orders',language==='id'?'Pesanan menunggu harga':'订单待核价',orderSkuCount]);
  segments.push(['needs',t('需要核价'),needsCount],['inactive',t('目录外'),c.products.length-activeCount]);
 }
 segments.push(['all',t('全部商品'),c.products.length]);
 if(canCreate)segments.push(['selected',t('已选商品'),selected.size]);
 const query=search.trim().toLowerCase();
 const searchMatches=c.products.filter((p:Row)=>initialSku&&search===initialSku?p.sku===initialSku:
   `${p.sku} ${p.name}`.toLowerCase().includes(query)||pending.get(p.sku)?.some(line=>line.orderNo.toLowerCase().includes(query)));
 const withoutQuote=(p:Row)=>p.available>0&&!canQuote(p,date);
 const filtered=searchMatches.filter((p:Row)=>{
  if(filter==='fx')return p.fxBase&&canQuote(p,date);
  if(filter==='fixed')return !p.fxBase&&canQuote(p,date);
  if(filter==='stock')return orderStockLimit(p)>0;
  if(filter==='unverified')return p.stockStatus!=='ready';
  if(filter==='priced')return canQuote(p,date);
  if(filter==='expired')return priceStatus(p,date)==='expired';
  if(filter==='unpriced')return !canQuote(p,date);
  if(filter==='stockUnpriced')return withoutQuote(p);
  return true;
 });
 const matches=filtered.filter((p:Row)=>{
  if(scope==='selected')return selected.has(p.sku);
  if(scope==='active')return p.active;
  if(scope==='orders')return waiting(p);
  if(scope==='needs')return needs(p);
  if(scope==='inactive')return !p.active;
  return true;
 });
 if(scope==='needs'&&orderSkuCount)matches.sort((a:Row,b:Row)=>Number(waiting(b))-Number(waiting(a)));
 const searchLabel=orderSkuCount&&scope!=='selected'?(language==='id'?'Cari SKU, produk, atau nomor pesanan':'搜索 SKU、商品或待核订单号'):t('搜索 SKU / 商品');
 const outsideCount=filtered.length||(query?searchMatches.length:0);
 const priced=c.products.filter((p:Row)=>canQuote(p,date)).length;
 const stockUnpriced=c.canManage?c.products.filter(withoutQuote).length:0;
 const pages=Math.max(1,Math.ceil(matches.length/40)),current=Math.min(page,pages-1),products=matches.slice(current*40,current*40+40);
 const eligible=products.filter((p:Row)=>canQuote(p,date));
 const select=(kind:string,row:Row)=>{if(!leave())return;setEditor(kind==='edit'?{...row,session:++editSession.current,
  variants:row.variantKey&&row.variantColor?c.products.filter((r:Row)=>r.variantKey===row.variantKey&&r.variantColor&&r.variantColor!==row.variantColor&&r.sku!==row.sku):[]
 }:null);setRequestSku(kind==='request'?row.sku:'');setReview(kind==='review'?row:null);};
 return <section className="wh-catalog">
  <div className="wh-catalog-intro"><div><h4>{t('库存与批发报价')}</h4></div><small>{t('最近成功读取')} · {stamp(c.asOf)}</small></div>
  <div className="wh-catalog-metrics">{[['可接单库存',c.totals.available],['有货 SKU',c.totals.stocked],['有效报价 SKU',priced],['库存待核实 SKU',c.totals.unverified]].map(([label,value])=><article key={label}><span>{t(label)}</span><strong>{fmt(value)}</strong></article>)}</div>
  {c.canManage&&<section className="wh-fx-control" aria-label={t('汇率与报价')}>
   <div className="wh-fx-summary">
    <div>
     <strong>{fx?'1 CNY = '+fx.rate+' IDR':t('等待本小时汇率，沿用原报价')}</strong>
     <span>{t('自动换算 {0} 款，固定印尼盾 {1} 款',[linked,priced-linked])}</span>
     <small><a href="https://ccvia.app" target="_blank" rel="noreferrer">CC</a> · {t('每小时更新')}
      {fx&&<> · {t('汇率生效')} {stamp(fx.effectiveAt)}{fx.fetchedAt&&<> · {t('最近取价')} {stamp(fx.fetchedAt)}</>}
       {fx.nextUpdateAt&&<> · {t('预计下次更新')} {stamp(fx.nextUpdateAt)}</>} · {t('雅加达时间')}</>}
     </small>
    </div>
    <button className="btn" type="button" disabled={busy} onClick={()=>mutate('priceFxRefresh',{})}>{t('立即刷新汇率')}</button>
   </div>
   {priced>linked&&<div className="wh-fx-fixed-help">
    {t('要让固定价随汇率更新，请录入并保存人民币标准价和最低价。')}
    <button type="button" className="wh-price-link" onClick={()=>{
     setScope('all');setFilter('fixed');setSearch('');setPage(0);
     catalogList.current?.scrollIntoView({block:'start'});
    }}>{t('查看固定报价')} →</button>
   </div>}
   <WholesaleFxBulk products={c.products} fx={fx} busy={busy} mutate={mutate}/>
  </section>}
  <details className="wh-stock-method"><summary>{t('库存计算方式')}</summary><p>{t('印尼总库存合并 TikTok 与 Shopee 独立份额；可接单库存已扣预留，不含待上架、隔离和在途。缺失或异常库存显示待核实。')}</p></details>
  {stockUnpriced>0&&<button type="button" className="wh-price-link" onClick={()=>{setScope('all');setFilter('stockUnpriced');setSearch('');setPage(0);}}>{t('有货无有效报价')} · {fmt(stockUnpriced)} SKU →</button>}
  <div ref={catalogList} className="panel wh-catalog-panel">
   <div className="wh-scope-tabs">{segments.map(([value,label,count])=><button type="button" key={value} aria-pressed={scope===value} onClick={()=>{setScope(value);setPage(0);setFilter('all');if(value==='selected'||value==='orders')setSearch('');}}>{label} <span>{fmt(count)}{value==='orders'&&' SKU'}</span></button>)}</div>
   <div className="wh-catalog-tools"><input aria-label={searchLabel} placeholder={searchLabel} type="search" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}}/><select aria-label={t('筛选')} value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}>{[['all','全部状态'],...(c.canManage?[['fx','随汇率更新'],['fixed','固定印尼盾']]:[]),['priced','仅看有效报价'],['stock','仅看有货'],['stockUnpriced','有货无有效报价'],['expired','报价已过期'],['unpriced','待核价或失效'],['unverified','库存待核实']].map(([v,l])=><option key={v} value={v}>{t(l)}</option>)}</select><small>{t('商品数量')} · {matches.length}</small></div>
   {canCreate&&<QuoteTools actorId={data.actor.id} selected={selected} busy={busy} exporting={exporting} setExporting={setExporting}
    pageCount={eligible.length} checkedCount={eligible.filter((p:Row)=>selected.has(p.sku)).length}
    togglePage={checked=>changeSelection(eligible,checked)} clear={()=>updateQuote(new Map())}/>}
   <div key={[scope,current,search,filter].join(":")} className="table-wrap wh-stock-wrap">
    <table className="wh-stock-table">
     <thead><tr>{['SKU / 商品','账面 / 预留','可接单库存','待上架 / 隔离','标准 / 最低报价','报价有效期','操作'].map(l=><th key={l}>{t(l)}</th>)}</tr></thead>
     <tbody>{products.map((p:Row)=>{
      const picked=canCreate&&selected.has(p.sku),status=priceStatus(p,date),valid=status==='published';
      const available=orderWarehouseLimit(p),transfer=orderOffsiteLimit(p,''),canApply=orderStockLimit(p)>0;
      return <tr key={p.sku} className={picked?'wh-quote-selected':''}>
       <td data-label={t("SKU / 商品")}>
        <div className="wh-quote-product">
         {canCreate&&<input type="checkbox" aria-label={t('选择 {0} 加入客户报价',[p.sku])} checked={picked}
          disabled={busy||exporting||(!picked&&!valid)} onChange={e=>changeSelection([p],e.target.checked)}/>}
         <strong><SkuLabel sku={p.sku} description={p.name}/></strong>
        </div>
        {picked&&(!valid||selected.get(p.sku)!==p.price.version)&&<small className="wh-warning">{t('报价已变更，请重新勾选')}</small>}
        {p.demand&&p.needsPricing&&!waiting(p)&&<small className="wh-warning">{t('有订单或特批申请')}</small>}
       </td>
       <td data-label={t("账面 / 预留")}>{p.onHand===null?'—':fmt(p.onHand)} / {p.reserved===null?'—':fmt(p.reserved)}</td>
       <td className="wh-catalog-available" data-label={t("可接单库存")}><strong className={available!==null?'wh-catalog-stock':'wh-warning'}>{available===null?t('待核实'):fmt(available)}</strong>
        {canCreate&&transfer>0&&<small>{language==='id'?'Transfer langsung hingga':'仓外最多可直转'} {fmt(transfer)}</small>}
        {canCreate&&!canApply&&<small className="wh-warning">{language==='id'?'Belum bisa diajukan':'暂不可申请出库'}</small>}
       </td>
       <td data-label={t("待上架 / 隔离")}>{p.pending===null?'—':fmt(p.pending)} / {p.quarantine===null?'—':fmt(p.quarantine)}</td>
       <CatalogPrice price={p.price} status={status} manager={c.canManage} base={p.fxBase} issue={p.fxIssue} lines={pending.get(p.sku)}/>
       <td><div className="wh-catalog-row-actions">{canCreate&&<><button className="btn" disabled={busy||!valid||!canApply} onClick={()=>startOrder({sku:p.sku,unitPrice:p.price.standardPrice,priceVersion:p.price.version,qty:1})}>{t('按报价申请出库')}</button><button className="btn" disabled={busy} onClick={()=>select('request',p)}>{t('申请特批价格')}</button></>}{c.canManage&&<button className="btn" disabled={busy} onClick={()=>select('edit',p)}>{t('维护报价')}</button>}</div></td>
      </tr>;
     })}</tbody>
    </table>
   </div>
   {!products.length&&<p className="wh-empty">{scope==='orders'&&!orderSkuCount?(language==='id'?'Tidak ada pesanan yang menunggu harga.':'当前没有待核价的订单。'):scope==='selected'&&!selected.size?t('在批发目录中勾选商品，即可在这里核对报价。'):t('没有符合条件的商品')}</p>}
   {!matches.length&&outsideCount>0&&scope!=='selected'&&(query||filter!=='all')&&
    <button type="button" className="wh-price-link" onClick={()=>{setScope('all');if(!filtered.length)setFilter('all');setPage(0);}}>
     {t('在全部商品中查看 {0} 个匹配结果',[outsideCount])} →
    </button>}
   {pages>1&&<div className="report-pagination"><button className="btn" disabled={!current} onClick={()=>setPage(current-1)}>{t('上一页')}</button><span>{current+1} / {pages}</span><button className="btn" disabled={current+1>=pages} onClick={()=>setPage(current+1)}>{t('下一页')}</button></div>}
  </div>
  <div ref={target} className="wh-catalog-editor">{c.canManage&&editor&&<PriceEditor lines={pending.get(editor.sku)} key={editor.session} products={c.products} product={{...editor,fx,costBasis:c.costBases?.[editor.sku]}} history={c.priceHistory.filter((p:Row)=>p.sku===editor.sku)} busy={busy} mutate={mutate} close={()=>setEditor(null)}/>}{requestSku&&<PriceRequestForm key={requestSku} sku={requestSku} data={data} busy={busy} mutate={mutate} close={()=>setRequestSku('')}/>} {review&&<PriceDecision key={review.id} request={review} product={c.products.find((p:Row)=>p.sku===review.sku)} busy={busy} mutate={mutate} close={()=>setReview(null)}/>}</div>
  {(canCreate||c.canManage)&&<div className="panel wh-catalog-panel"><div className="panel-head"><h4>{t('特批价格申请')}</h4><span className="wh-badge wait">{t('待审批')} · {c.requests.filter((r:Row)=>r.status==='pending').length}</span></div><p className="wh-copy">{t('特批价仅供指定客户、SKU、数量及期限使用，一次申请对应一张出库单。批准价格不预留库存；取消出库后需重新申请特批。')}</p><div className="table-wrap"><table><thead><tr>{['客户 / 销售','SKU / 件数','申请 / 批准单价','状态 / 有效期','依据 / 审批意见','操作'].map(l=><th key={l}>{t(l)}</th>)}</tr></thead><tbody>{c.requests.map((r:Row)=><tr key={r.id}><td>{r.customer_name}<small>{r.sales_name}</small></td><td><SkuLabel sku={r.sku}/><small>{fmt(r.qty)}</small></td><td>{money(r.requested_price)}<small>{r.approved_price?money(r.approved_price):'—'}</small></td><td>{t(r.used_order_id?'已用于出库申请':r.status==='approved'&&r.valid_until<today()?'报价已过期':statusNames[r.status])}<small>{r.valid_until||'—'}</small></td><td>{r.requested_reason}<small>{r.decision_reason}</small></td><td>{r.status==='pending'&&data.actor.role==='管理员'&&r.sales_user_id!==data.actor.id&&<button className="btn primary" disabled={busy} onClick={()=>select('review',r)}>{t('审批价格')}</button>}{r.status==='approved'&&!r.used_order_id&&r.valid_until>=today()&&(r.sales_user_id===data.actor.id||data.actor.role==='管理员')&&<button className="btn" disabled={busy||!orderStockLimit(c.products.find((p:Row)=>p.sku===r.sku),r.customer_id)} onClick={()=>startOrder({sku:r.sku,unitPrice:r.approved_price,qty:r.qty,customerId:r.customer_id,priceRequestId:r.id})}>{t('按特批价申请出库')}</button>}</td></tr>)}</tbody></table></div>{!c.requests.length&&<p className="wh-empty">{t('暂无特批价格申请')}</p>}</div>}
 </section>;
}
const costFields=[['purchaseCost','采购成本 / 件'],['freightCost','海运费用 / 件'],['taxCost','税费 / 件'],['inboundCost','入仓费用 / 件']];
const emptyCost={purchaseCost:'',freightCost:'',taxCost:'',inboundCost:'',costReference:''};
function landedMinor(input:Row){
 const fields=costFields.map(([key])=>input[key]);
 if(!fields.every(value=>/^\d+(\.\d{1,2})?$/.test(value)&&Number(value)<=1e10))return 0;
 const minor=fields.reduce((total,value)=>total+Math.round(Number(value)*100),0);
 return minor<=1e12?minor:0;
}
function PriceEditor({product,history,busy,mutate,close,lines,products}:{lines?:PricingLine[];products?:Row[];product:Row;history:Row[];busy:boolean;mutate:Mutate;close:()=>void}){
 const {language,t,money,stamp}=useWholesaleLanguage(),old=history[0];
 const [form,setForm]=useState({
  priceCurrency:product.fxBase||!old?'CNY':'IDR',
  standardCny:String(product.fxBase?.standardCny||''),minimumCny:String(product.fxBase?.minimumCny||''),
  purchaseCost:old?String(old.purchase_minor/100):'',freightCost:old?String(old.freight_minor/100):'',taxCost:old?String(old.tax_minor/100):'',inboundCost:old?String(old.inbound_minor/100):'',standardMarkup:old?String(old.standard_markup_bp/100):'25',minimumMarkup:old?String(old.minimum_markup_bp/100):'20',rounding:old?String(old.rounding):'100',standardPrice:old?String(old.standard_price):'',minimumPrice:old?String(old.minimum_price):'',longTerm:!!product.price.longTerm,validUntil:product.price.status==='published'&&product.price.validUntil?product.price.validUntil:validDefault(),costReference:old?.cost_reference||'',reason:''});
 const [individual,setIndividual]=useState(new Map<string,typeof emptyCost>());
 const [picks,setPicks]=useState(new Map<string,'manual'|'quick'>());
 const [dirty,setDirty]=useState(false);const leave=useDirtyGuard(dirty);
 const [confirmed,setConfirmed]=useState({cost:'',variants:''});
 const resetChecks=()=>{setDirty(true);setConfirmed({cost:'',variants:''});};
 const changeIndividual=(sku:string,value?:typeof emptyCost)=>{
  resetChecks();
  const next=new Map(individual);
  if(value)next.set(sku,value);else next.delete(sku);
  setIndividual(next);
 };
 const set=(key:string,value:string|boolean)=>{
  resetChecks();
  if(key.endsWith('Cost'))setPicks(prev=>new Map([...prev].filter(([,source])=>source==='manual')));
  setForm(f=>({...f,[key]:value}));
 };
 const auto=form.priceCurrency==='CNY',fx=product.fx;
 const rateKey=auto&&fx?fx.effectiveAt+' / '+fx.rate:'fixed';
 let preview=null,issue='';
 if(auto&&fx&&form.standardCny&&form.minimumCny){
  try{preview=convertCnyQuote(form.standardCny,form.minimumCny,fx.rate);}
  catch(error){issue=(error as Error).message;}
 }

 const identity={sku:product.sku,priceVersion:product.price.version,scopeVersion:product.scopeVersion};
 const scopeChange=async()=>{
  const action=product.price.status==='published'?'priceWithdraw':'priceScope';
  if(await mutate(action,{...identity,listed:!product.active,reason:form.reason})){setDirty(false);close();}
 };
 const cost=landedMinor(form);
 const calc=(markup:string)=>{try{return markedPrice(cost,Math.round(Number(markup)*100),Number(form.rounding));}catch{return null;}};
 const date=today(),live=products&&new Map(products.map(row=>[row.sku,row]));
 const stale=(row:Row)=>{
  if(!live)return false;
  const current=live.get(row.sku);
  return !current||current.price.version!==row.price.version||current.scopeVersion!==row.scopeVersion||
   current.variantCost?.token!==row.variantCost?.token||current.variantKey!==row.variantKey||current.variantColor!==row.variantColor;
 };
 const anchorStale=product.stale||stale(product);
 const variants:Row[]=product.variants??[];
 const deltaFormat=new Intl.NumberFormat(language==='id'?'id-ID':'zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
 const options=variants.map(v=>{
  const {costStatus,cnyStatus,deltaMinor,needsReview}=variantCostComparison(product.variantCost,v.variantCost,cost);
  const hasCost=v.variantCost?.totalMinor>0,status=priceStatus(v,date),outdated=stale(v);
  const separate=!hasCost&&costStatus==='different';
  const quick=cnyStatus==='same'&&deltaMinor!==null&&!needsReview&&status==='published'&&v.active&&!outdated;
  const difference=deltaMinor?t(deltaMinor>0?'到仓成本比本款高 {0}':'到仓成本比本款低 {0}',[
   'IDR '+deltaFormat.format(Math.abs(deltaMinor)/100)
  ]):'';
  const ownCost=hasCost?undefined:individual.get(v.sku)??(separate?emptyCost:undefined);
  return {v,costStatus,cnyStatus,needsReview,difference,hasCost,status,outdated,separate,quick,ownCost};
 });
 const quickOptions=options.filter(o=>o.quick),manualOptions=options.filter(o=>!o.quick);
 const selected=options.filter(({v})=>picks.has(v.sku));
 const exceptions=selected.filter(o=>!o.quick||o.costStatus!=='same');
 const outdated=anchorStale||selected.some(o=>o.outdated);
 const needsReselect=selected.some(o=>!o.quick&&picks.get(o.v.sku)==='quick');
 const incomplete=selected.some(({ownCost})=>ownCost&&(!landedMinor(ownCost)||ownCost.costReference.trim().length<4));
 const selectColors=(next:Map<string,'manual'|'quick'>)=>{setPicks(next);resetChecks();};
 const capacity=99-selected.length;
 const available=quickOptions.filter(({v})=>!picks.has(v.sku));
 const quickCount=Math.min(capacity,available.length);
 const quickLabel=selected.length===options.length?'已全部勾选':!capacity?'已达勾选上限':
  quickCount?'一键勾选同成本':quickOptions.length?'同成本颜色已选完':'请逐项勾选';
 const confirmKey=JSON.stringify([rateKey,date,selected.map(o=>[o.v.sku,o.status,o.costStatus,o.v.variantCost?.token])]);
 const checked=!outdated&&confirmed.cost===confirmKey;
 const variantsConfirmed=!exceptions.length||(!outdated&&confirmed.variants===confirmKey);
 const blocked=busy||outdated||needsReselect||incomplete||!checked||!variantsConfirmed||(auto&&!preview);
 const confirmInvalidated=!outdated&&((confirmed.cost&&!checked)||(confirmed.variants&&!variantsConfirmed));
 const publish=async(e:React.FormEvent)=>{
  e.preventDefault();
  if(blocked)return;
  if(await mutate('pricePublish',{...form,...identity,costConfirmed:checked,costToken:product.variantCost?.token,
   ...(auto?{fxDay:fx.day,fxRate:fx.rate,fxEffectiveAt:fx.effectiveAt}:{}),variantsConfirmed:exceptions.length>0&&variantsConfirmed,
   variants:selected.map(({v,costStatus,ownCost})=>({sku:v.sku,priceVersion:v.price.version,scopeVersion:v.scopeVersion,costToken:v.variantCost?.token,costStatus,...(ownCost?{ownCost}:{})}))
  })){setDirty(false);close();}
 };
 const standard=auto?preview?.standardPrice:form.standardPrice?Number(form.standardPrice):calc(form.standardMarkup);
 const minimum=auto?preview?.minimumPrice:form.minimumPrice?Number(form.minimumPrice):calc(form.minimumMarkup);
 const renderOption=({v,cnyStatus,needsReview,difference,hasCost,status,outdated,separate,ownCost}:typeof options[number])=>{
  const vc=v.variantCost,picked=picks.has(v.sku);
  const reason=cnyStatus==='different'?'人民币参考成本不同':!hasCost?'暂无核价成本':!cost?'请先填写本款到仓成本':
   cnyStatus==='missing'?'人民币参考成本不全':cnyStatus==='unconfirmed'?'人民币成本口径待核实':cnyStatus==='incomparable'?'人民币成本口径不同':
   difference?'人民币参考成本相同':'成本相同';
  return <div key={v.sku}><label className="wh-variant-row" data-selected={picked}>
   <input type="checkbox" aria-label={v.sku} checked={picked} disabled={busy||(!picked&&(!capacity||outdated))}
    onChange={e=>{const next=new Map(picks);if(e.target.checked)next.set(v.sku,'manual');else next.delete(v.sku);selectColors(next);}}/>
   <span><strong>{v.sku}</strong><small>{v.name}</small></span>
   <span><b className={cnyStatus==='same'&&hasCost&&cost?'':'wh-warning'}>{t(reason)}</b>
    <small>{hasCost?money(vc.totalMinor/100):separate?t('需填写独立成本'):null}{vc?.unitCny>0&&<>{(hasCost||separate)&&' · '}{t('参考成本 CNY {0}',[vc.unitCny])}</>}</small>
    {difference&&<small className="wh-warning">{difference}</small>}
    {needsReview&&<small className="wh-warning">{t('成本资料有变，待复核')}</small>}
   </span>
   <span>{!v.active&&<>{t('目录外')} · </>}{t(statusNames[status]||'待核价')}
    {status==='published'&&<small>{t('当前标准 / 最低')}<br/>{money(v.price.standardPrice)} / {v.price.minimumPrice?money(v.price.minimumPrice):'—'}</small>}
    {outdated&&<small className="wh-warning">{t('数据已变化，请重新打开')}</small>}
   </span>
  </label>
  {picked&&!hasCost&&<div className="wh-variant-own">
   {separate?<strong>{t('请为成本不同的新颜色填写独立成本和凭据')}</strong>:
    <label className="wh-check"><input type="checkbox" checked={!!ownCost} aria-label={t('为 {0} 填写独立成本和凭据',[v.sku])} disabled={busy}
     onChange={e=>changeIndividual(v.sku,e.target.checked?emptyCost:undefined)}/>{t('为 {0} 填写独立成本和凭据',[v.sku])}</label>}
   {ownCost?<div className="wh-grid">
    {costFields.map(([k,l])=><Field key={k} label={l}><input required type="number" inputMode="decimal" min="0" max="10000000000" step="0.01" disabled={busy}
     name={v.sku+'.'+k} aria-label={v.sku+' '+t(l)} value={ownCost[k as keyof typeof emptyCost]} onChange={e=>changeIndividual(v.sku,{...ownCost,[k]:e.target.value})}/></Field>)}
    <Field label="成本凭据 / 核价单编号"><input required minLength={4} maxLength={600} disabled={busy} name={v.sku+'.costReference'} aria-label={v.sku+' '+t('成本凭据 / 核价单编号')} value={ownCost.costReference}
     onChange={e=>changeIndividual(v.sku,{...ownCost,costReference:e.target.value})}/></Field>
    <span>{t('本次到仓成本')} <strong>{landedMinor(ownCost)?money(landedMinor(ownCost)/100):t('待核实')}</strong></span>
   </div>:<small>{t('仅在实际成本一致时共用本款成本和凭据，否则请填写独立成本。')}</small>}
  </div>}</div>;
 };
 return <form className="panel wh-catalog-panel" onSubmit={publish}><div className="panel-head"><h4>{t('维护报价')} · <SkuLabel sku={product.sku}/></h4><button type="button" className="btn" onClick={()=>{if(leave())close();}}>{t('关闭')}</button></div>
  {lines&&<PricingOrders lines={lines} editing/>}
  <div className="wh-scope-edit"><Field label="核价 / 调整依据"><input required minLength={4} maxLength={600} value={form.reason} onChange={e=>set('reason',e.target.value)}/></Field>
   <button className="btn" type="button" disabled={busy||anchorStale||form.reason.trim().length<4||selected.length>0} onClick={scopeChange}>{product.price.status==='published'?t('停用报价并移出目录'):product.active?t('移出批发目录'):t('加入目录待核价')}</button></div>
  {outdated&&<div className="notice warn" role="alert">{t('报价、目录或成本已变化。请关闭后重新打开维护报价。')}</div>}
  <div className="wh-grid wh-fx-inputs">
   <Field label="报价方式"><select value={form.priceCurrency} onChange={e=>set('priceCurrency',e.target.value)}>
    <option value="CNY">{t('人民币定价，随汇率更新')}</option><option value="IDR">{t('固定印尼盾')}</option>
   </select></Field>
   {auto&&<><Field label="人民币标准价"><input required type="number" inputMode="decimal" min="0.01" step="0.01" value={form.standardCny} onChange={e=>set('standardCny',e.target.value)}/></Field>
    <Field label="人民币最低价"><input required type="number" inputMode="decimal" min="0.01" step="0.01" value={form.minimumCny} onChange={e=>set('minimumCny',e.target.value)}/></Field></>}
  </div>
  {auto?<div className="wh-fx-preview-line" aria-live="polite">
   {fx?<><span>1 CNY = {fx.rate} IDR · {stamp(fx.effectiveAt)} · {t('雅加达时间')} · <a href="https://ccvia.app" target="_blank" rel="noreferrer">CC</a></span>
    <strong>{preview?t('标准价 {0} · 最低价 {1}',[money(preview.standardPrice),money(preview.minimumPrice)]):t(issue||'填写两档人民币价格后预览')}</strong>
    <small>{t('每小时按人民币基价换算，四舍五入到 100 印尼盾。已批准订单和特批价保持不变。')}</small>
    {confirmInvalidated&&<small role="alert">{t('汇率已更新，请核对换算结果并重新确认。')}</small>}</>:
    <><span>{t('等待本小时汇率，沿用原报价')}</span><button type="button" className="btn" disabled={busy} onClick={()=>mutate('priceFxRefresh',{})}>{t('立即刷新汇率')}</button></>}
  </div>: (product.fxBase||selected.some(({v})=>v.fxBase))&&<p className="notice warn">{t('发布固定印尼盾价格后，所选商品将停止自动换算。')}</p>}
  <p className="wh-copy">{t('填写每件到仓成本，统一为 IDR；未发生费用明确填 0。加成是成本加成，非销售毛利率。报价修改留存版本，已批准订单不变。')}</p>
  {product.costBasis&&<div className="notice info">{t('商品参考成本')} · {product.costBasis.unitCny==null?t('待核实'):'CNY '+product.costBasis.unitCny}
   {product.costBasis.productVersion!=null&&' · v'+product.costBasis.productVersion}
   {product.costBasis.referenceUnitIdr!=null&&<> · {t('按月度财务汇率折算成本')} {money(product.costBasis.referenceUnitIdr)}</>}
   {product.costBasis.basis==='landed'?' · '+t('完整到仓成本'):product.costBasis.basis==='purchase_freight'?' · '+t('仅包含采购与海运'):''}</div>}
  {old?.costNeedsReview&&<div className="notice warn">{t('成本资料或月度财务汇率有变化，请复核成本。')}</div>}
 <div className="wh-grid">{[...costFields,['standardMarkup','标准加成 %'],['minimumMarkup','最低加成 %']].filter(([key])=>!auto||!key.includes('Markup')).map(([k,l])=><Field key={k} label={l}><input required type="number" min="0" max={k.includes('Markup')?'1000':'10000000000'} step="0.01" value={form[k as keyof typeof form] as string} onChange={e=>set(k,e.target.value)}/></Field>)}{!auto&&<Field label="报价取整"><select value={form.rounding} onChange={e=>set('rounding',e.target.value)}>{[1,100,500,1000].map(n=><option key={n} value={n}>IDR {n}</option>)}</select></Field>}<Field label="报价有效期"><select value={form.longTerm?'long':'limited'} onChange={e=>set('longTerm',e.target.value==='long')}><option value="limited">{t('限时有效')}</option><option value="long">{t('长期有效')}</option></select></Field>{!form.longTerm&&<Field label="截止日期"><input type="date" required min={today()} value={form.validUntil} onChange={e=>set('validUntil',e.target.value)}/></Field>}</div>
  {!auto&&<p className="wh-catalog-calculation">{t('到仓单位成本')} · {cost?money(cost/100):'—'} {t('建议标准 / 最低')} · {calc(form.standardMarkup)?money(calc(form.standardMarkup)):'—'} / {calc(form.minimumMarkup)?money(calc(form.minimumMarkup)):'—'}</p>}
  <div className="wh-grid">{!auto&&[['standardPrice','核定标准报价 IDR'],['minimumPrice','核定最低报价 IDR']].map(([k,l])=><Field key={k} label={l}><input type="number" min="1" step="1" placeholder={t('留空采用建议价')} value={form[k as 'standardPrice'|'minimumPrice']} onChange={e=>set(k,e.target.value)}/></Field>)}<Field label="成本凭据 / 核价单编号"><input required minLength={4} maxLength={600} value={form.costReference} onChange={e=>set('costReference',e.target.value)}/></Field></div>
  {options.length>0&&<details className="wh-variants" open>
   <summary>{t('同款其他颜色')} · {selected.length} / {options.length}</summary>
   <div className="wh-variant-tools">
    <span>{t('本次到仓成本')} <strong>{cost?money(cost/100):'—'}</strong>{product.variantCost?.unitCny>0&&<> · {t('参考成本 CNY {0}',[product.variantCost.unitCny])}</>}</span>
    <button className="btn" type="button" disabled={busy||anchorStale||!quickCount} onClick={()=>{
     const next=new Map(picks);
     for(const {v} of available.slice(0,quickCount))next.set(v.sku,'quick');
     selectColors(next);
    }}>{t(quickLabel)}{quickCount>0&&' · '+quickCount}</button>
    <button className="btn" type="button" disabled={busy||!selected.length} onClick={()=>selectColors(new Map())}>{t('清空勾选')}</button>
   </div>
   {selected.some(({v})=>picks.get(v.sku)==='quick')&&<small>{t('修改本款成本会取消一键勾选，保留手选颜色。')}</small>}
   {available.length>capacity&&<small className="wh-warning">{t('每次最多勾选 99 个其他颜色，剩余颜色请分批发布。')}</small>}
   {quickOptions.length>0&&<div className="wh-variant-group">
    <strong>{t('人民币参考成本相同 · 报价有效')} · {quickOptions.length}</strong>
    {quickOptions.map(renderOption)}
   </div>}
   {manualOptions.length>0&&<div className="wh-variant-group">
    <strong>{t('需逐项核对')} · {manualOptions.length}</strong>
    {manualOptions.map(renderOption)}
   </div>}
  </details>}
  {selected.length>0&&<div className="wh-variant-review" aria-live="polite">
   <strong>{t('同步至 {0} 个其他颜色',[selected.length])} · {t(auto?'人民币定价，随汇率更新':'固定印尼盾')}</strong>
   <span>{t('标准价 {0} · 最低价 {1}',[standard?money(standard):'—',minimum?money(minimum):'—'])} · {form.longTerm?t('长期有效'):t('有效至 {0}',[form.validUntil||'—'])}</span>
   <small>{t('发布后所选颜色将加入目录。已有成本记录的颜色保留各自的成本和凭据。')}</small>
   {exceptions.some(o=>!o.hasCost&&!o.ownCost)&&<small className="wh-warning">{t('以下颜色将使用本次成本和凭据')} · {exceptions.filter(o=>!o.hasCost&&!o.ownCost).map(o=>o.v.sku).join(' · ')}</small>}
   {incomplete&&<small className="wh-warning">{t('请填齐独立成本和凭据，到仓成本合计须大于零。')}</small>}
   {needsReselect&&<small role="alert">{t('勾选条件已变化，请取消对应颜色并重新核对。')}</small>}
  </div>}
  {!auto&&confirmInvalidated&&<small role="alert" className="wh-warning">{t('报价条件已变化，请重新核对并确认。')}</small>}
  {exceptions.length>0&&<label className="wh-check wh-variant-confirm"><input type="checkbox" checked={variantsConfirmed} disabled={busy||outdated||needsReselect||incomplete||(auto&&!preview)}
   onChange={e=>{setDirty(true);setConfirmed({...confirmed,variants:e.target.checked?confirmKey:''});}}/>
   <span>{t('已逐项核对以下颜色的成本、报价和上架状态，确认同步发布。')}
    {exceptions.map(({v,difference})=><small key={v.sku}>{v.sku}{difference&&' · '+difference}</small>)}
   </span></label>}
  <label className="wh-check"><input type="checkbox" checked={checked} disabled={busy||outdated||needsReselect||incomplete||(auto&&!preview)}
   onChange={e=>{setDirty(true);setConfirmed({...confirmed,cost:e.target.checked?confirmKey:''});}}/>{t('成本已核实，各项费用没有遗漏')}</label>
  <div className="wh-actions"><button className="btn primary" disabled={blocked}>{t('发布并加入批发目录')} · {1+selected.length} SKU</button></div>
  <QuoteHistory sku={product.sku} latest={old}/>
 </form>;
}
function QuoteHistory({sku,latest}:{sku:string;latest?:Row}){
 const {t,money,stamp}=useWholesaleLanguage();
 const [older,setOlder]=useState<Row[]>([]),[loading,setLoading]=useState(false),[failed,setFailed]=useState(false);
 if(!latest)return null;
 const rows=[latest,...older],before=rows[rows.length-1].version;
 async function more(){
  setLoading(true);setFailed(false);
  try{
   const res=await fetch('/api/wholesale?'+new URLSearchParams({view:'priceHistory',sku,before:String(before)}),{cache:'no-store'});
   if(!res.ok)throw Error();
   const items:Row[]=await res.json();
   if(!items.length)throw Error();
   setOlder(prev=>prev.concat(items));
  }catch{setFailed(true);}finally{setLoading(false);}
 }
 return <details><summary>{t('核价历史')} · {latest.version}</summary>
  {rows.map(h=><p key={h.id}>v{h.version} · {stamp(h.created_at)} · {h.actor_name} · {t(statusNames[h.status])} · {money(h.standard_price)} / {money(h.minimum_price)}
   {h.fx_day&&<><br/>CNY {(h.standard_cents/100).toFixed(2)} / {(h.minimum_cents/100).toFixed(2)} · 1 CNY = {h.fx_rate} IDR{h.fx_effective&&<> · {stamp(h.fx_effective)} · {t('雅加达时间')}</>}{h.fx_provider==='CC'&&<> · <a href="https://ccvia.app" target="_blank" rel="noreferrer">CC</a></>}</>}
   <br/>{h.cost_reference} · {h.reason}</p>)}
  {before>1&&<button className="btn" type="button" onClick={more} disabled={loading}>{t(failed?'读取失败，点击重试':'查看更早报价')}</button>}
 </details>;
}
function PriceRequestForm({sku,data,busy,mutate,close}:{sku:string;data:Row;busy:boolean;mutate:Mutate;close:()=>void}){
 const {t}=useWholesaleLanguage();const [form,setForm]=useState({customerId:'',qty:'1',unitPrice:'',reason:''});const leave=useDirtyGuard(Boolean(form.customerId||form.reason||form.unitPrice));
 return <form className="panel wh-catalog-panel" onSubmit={async e=>{e.preventDefault();if(await mutate('priceRequestCreate',{...form,sku}))close();}}><div className="panel-head"><h4>{t('申请特批价格')} · <SkuLabel sku={sku}/></h4><button className="btn" type="button" onClick={()=>{if(leave())close();}}>{t('关闭')}</button></div><div className="wh-grid"><Field label="客户"><select required value={form.customerId} onChange={e=>setForm({...form,customerId:e.target.value})}><option value="">{t('选择客户')}</option>{data.customers.filter((r:Row)=>r.active!==0&&(r.sales_user_id===data.actor.id||data.actor.role==='管理员')).map((r:Row)=><option key={r.id} value={r.id}>{r.name}</option>)}</select></Field><Field label="申请件数"><input type="number" min="1" step="1" required value={form.qty} onChange={e=>setForm({...form,qty:e.target.value})}/></Field><Field label="申请单价 IDR"><input type="number" min="1" step="1" required value={form.unitPrice} onChange={e=>setForm({...form,unitPrice:e.target.value})}/></Field><Field label="申请依据"><textarea required minLength={4} maxLength={600} value={form.reason} onChange={e=>setForm({...form,reason:e.target.value})}/></Field></div><button className="btn primary" disabled={busy}>{t('提交价格申请')}</button></form>;
}
function PriceDecision({request:r,product:p,busy,mutate,close}:{request:Row;product:Row;busy:boolean;mutate:Mutate;close:()=>void}){
 const {t,money}=useWholesaleLanguage(),[form,setForm]=useState({unitPrice:String(r.requested_price),validUntil:validDefault(),reason:'',priceExceptionConfirmed:false}),leave=useDirtyGuard(Boolean(form.reason||form.priceExceptionConfirmed));
 const exception=p.price.status!=='published'||Number(form.unitPrice)<p.price.minimumPrice;
 const decide=async(decision:string)=>{if(await mutate('priceRequestDecide',{...form,decision,requestId:r.id,version:r.version,priceVersion:p.price.version}))close();};
 return <form className="panel wh-catalog-panel" onSubmit={e=>{e.preventDefault();void decide('approve');}}><div className="panel-head"><h4>{t('审批价格')} · <SkuLabel sku={r.sku}/></h4><button className="btn" type="button" onClick={()=>{if(leave())close();}}>{t('关闭')}</button></div><p>{r.customer_name} · {r.qty} · {money(r.requested_price)} · {r.requested_reason}</p><p>{t('当前标准 / 最低')} · {p.price.standardPrice?money(p.price.standardPrice):t('待核价')} / {p.price.minimumPrice?money(p.price.minimumPrice):'—'}</p><div className="wh-grid"><Field label="批准单价 IDR"><input required type="number" min="1" step="1" value={form.unitPrice} onChange={e=>setForm({...form,unitPrice:e.target.value})}/></Field><Field label="报价有效期"><input required type="date" min={today()} value={form.validUntil} onChange={e=>setForm({...form,validUntil:e.target.value})}/></Field><Field label="审批依据"><textarea required minLength={4} maxLength={600} value={form.reason} onChange={e=>setForm({...form,reason:e.target.value})}/></Field></div>{exception&&<label className="wh-check wh-warning"><input type="checkbox" checked={form.priceExceptionConfirmed} onChange={e=>setForm({...form,priceExceptionConfirmed:e.target.checked})}/>{t('已核实价格例外，同意本客户按本次特批价申请出库')}</label>}<div className="wh-actions"><button className="btn primary" disabled={busy||(exception&&!form.priceExceptionConfirmed)}>{t('批准价格申请')}</button><button className="btn danger" type="button" disabled={busy||form.reason.trim().length<4} onClick={()=>void decide('reject')}>{t('驳回')}</button></div></form>;
}
