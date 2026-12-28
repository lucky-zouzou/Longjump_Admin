"use client";
import {OffsiteLedger,OffsiteReceipt,splitRemaining} from './wholesale-transfer';
import OutboundFields,{shipmentWarehouse,DispatchWarehouseInput} from './outbound-fields';
import {workspaceResourceUrl} from '../lib/operator-workspace-client.mjs';
import OfflineSalesCompass from './offline-sales-compass';
import ContextHelp from './context-help';
import WholesaleWorkflow from "./wholesale-workflow";
import {OrderStockLine,orderStockLimit} from "./wholesale-order-stock";
import "./wholesale-workflow.css";
import SkuLabel from './sku-label';

import {validOrderDraft} from "../lib/workspace-model.mjs";
import {useVisibleRefresh,useDirtyGuard,useLocalDraft} from "./workspace-hooks";
import WholesaleCatalog from "./wholesale-catalog";
import {DocumentReader} from './document-tools';
import {Suspense,lazy} from 'react';
const WhatsAppSales=lazy(()=>import('./whatsapp-sales'));
const Biteship=lazy(()=>import('./biteship'));
const BiteshipFill=lazy(()=>import('./biteship').then(m=>({default:m.BiteshipFill})));
const FieldKpi=lazy(()=>import('./field-kpi'));
const Xendit=lazy(()=>import('./xendit'));
import CustomerProfiles from "./wholesale-customer-profiles";
import WebsiteLeads from "./website-leads";

import "./wholesale.css";
import CustomerReceipts from "./wholesale-receipts";
import { SALE_TYPES,saleTypeLabel,consignmentSold } from "../lib/wholesale-types.mjs";
import FieldSales from "./field-sales";
import TableImport from "./table-import";
import {matchImportItems} from "../lib/tabular-import.mjs";
import {duplicateReturnRows,returnProofConflict,returnProofKey,returnProofLine,invalidProofLine,invalidProofRef} from "../lib/wholesale-return-proof.mjs";
import { CustomerMaintenance, FinanceCorrection, BankReceiptManager, PeriodManager } from "./wholesale-management-ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWholesaleLanguage,WholesaleLanguageSwitch } from "./wholesale-language";
import { wholesaleDownloadName,wholesaleValidationMessage } from "../lib/wholesale-i18n.mjs";
import { filterWholesaleOrders } from "../lib/wholesale-order-list.mjs";
import { hasPermission } from "../lib/permissions.mjs";

// The API returns joined, permission-scoped records from the wholesale ledger.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row=Record<string,any>;
type Mutate=(action:string,payload:Row)=>Promise<boolean>;
type OrderFeedback={orderId:string;kind:"pending"|"error"|"success";message:string};
const labels:Record<string,string>={pending:"待审批",approved:"待打包",packing:"打包中",partial:"部分发货",completed:"已完成发货",closed:"部分发货已结单",rejected:"已驳回",cancelled:"已取消"};
const workflowPhaseLabels:Record<string,string>={supply_review:"供应链核库存与价格",customer_confirm:"等待客户确认",release_pending:"等待满足放货条件",warehouse_assign:"等待物流安排仓库",packing:"等待仓库打包",shipping:"可登记实际发货"};
const waitingForPrice=(o:Row)=>o.status==="pending"&&Boolean(o.pendingPriceSkus?.length);
const proposedTotal=(o:Row)=>waitingForPrice(o)||o.status==="pending"&&Boolean(o.priceResolvedSkus?.length);
const quoteReason=(status?:string)=>status==="expired"?"报价已过期":status==="withdrawn"?"报价已停用":status==="unpriced"?"尚未发布批发价":"未读取到报价";
// Publishing a price need not bump the order version. Reuse the mounted
// review form on refresh, but never apply edited fields to another version.
function refreshedOrder(current:Row|null,selected:string,fresh?:Row){
  if(!current||current.id!==selected)return fresh||null;
  if(current.workflow&&current.status==="pending"&&fresh&&current.version===fresh.version)return fresh;
  return current;
}
const orderStatusLabel=(order:Row)=>{
  if(waitingForPrice(order))return "待财务核价";
  if(order.status==="pending"&&order.priceResolvedSkus?.length)return "报价已关联，待审核";
  if(order.workflow?.phase==="warehouse_assign"&&order.transfers?.length){
    const {hasDirect,hasWarehouse}=splitRemaining(order.items,order.transfers);
    if(hasDirect&&!hasWarehouse)return "等待物流安排交接";
  }
  return workflowPhaseLabels[order.workflow?.phase]||labels[order.status];
};
const financeLabels:Record<string,string>={receipt:"确认回款",refund:"确认退款",invoice:"登记开票",invoice_void:"登记开票冲销"};
const today=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
function Field({label,children,wide=false}:{label:string;children:React.ReactNode;wide?:boolean}){
  const {t}=useWholesaleLanguage();return <label className={wide?"wh-field wh-wide":"wh-field"}><span>{t(label)}</span>{children}</label>;}
function Badge({value,order}:{value:string;order?:Row}){
  const {t}=useWholesaleLanguage();return <span style={order?{whiteSpace:"normal"}:undefined} className={`wh-badge ${value==="completed"||value==="已回款"?"done":value==="pending"||value==="approved"||value==="partial"||value==="未回款"||value==="待退款"?"wait":""}`}>{t(order?orderStatusLabel(order):labels[value]||value)}</span>;}
function Panel({title,children,action}:{title:string;children:React.ReactNode;action?:React.ReactNode}){
  const {t}=useWholesaleLanguage();return <section className="panel wh-panel"><div className="panel-head"><h4>{t(title)}</h4>{action}</div>{children}</section>;}
function Empty({children}:{children:React.ReactNode}){
  return <p className="wh-empty">{children}</p>;}
async function responseJson(response:Response){const result=await response.json();if(!response.ok)throw Object.assign(new Error(result.errorKey||result.error||"操作失败"),{status:response.status});return result;}

function OrderActionFeedback({feedback}:{feedback?:OrderFeedback|null}){
  const {t}=useWholesaleLanguage(),target=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(feedback&&feedback.kind!=="pending"){
      target.current?.focus({preventScroll:true});
      target.current?.scrollIntoView({block:"center",behavior:"smooth"});
    }
  },[feedback]);
  if(!feedback)return null;
  return <div ref={target} tabIndex={-1} className={`wh-order-feedback ${feedback.kind}`} role={feedback.kind==="error"?"alert":"status"}>{t(feedback.message)}</div>;
}

type WholesaleProps={actor:Row;onChanged:()=>Promise<void>;route:Row;navigate:(next:Row,replace?:boolean)=>boolean};
export default function Wholesale(props:WholesaleProps){
  // Drop the prior account's open drawer, local ledger and pending order navigation together.
  const {id,role,site,channel,responsibility_unit,executionCapabilities}=props.actor;
  const scope=JSON.stringify([id,role,site,channel,responsibility_unit,executionCapabilities]);
  return <WholesaleWorkspace key={scope} {...props}/>;
}

function WholesaleWorkspace({actor:workspaceActor,onChanged,route,navigate}:WholesaleProps){
  const {t,language,fmt,money,stamp}=useWholesaleLanguage();
  const leadView=route.view==="leads";
  const independent=leadView||route.view==='kpi'||route.view==='xendit'||route.view==='biteship';
  const leave=useDirtyGuard(false);
  const surface=useRef<HTMLDivElement>(null);
  useEffect(()=>{surface.current?.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>("input,select,textarea").forEach(field=>field.setCustomValidity(""));},[language]);
  const validate=(event:React.FormEvent<HTMLDivElement>)=>{const field=event.target as HTMLInputElement;if(typeof field.setCustomValidity==="function")field.setCustomValidity(wholesaleValidationMessage(language,field.validity,{min:field.min,max:field.max,minLength:field.minLength}));};
  const clearValidation=(event:React.FormEvent<HTMLDivElement>)=>{const field=event.target as HTMLInputElement;if(typeof field.setCustomValidity==="function")field.setCustomValidity("");};
  const [month,updateMonth]=useState(route.month||today().slice(0,7)),[data,setData]=useState<Row|null>(null),[view,updateView]=useState(route.view||""),[selected,updateSelected]=useState(route.entity||""),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[loading,setLoading]=useState(true),[search,updateSearch]=useState(route.search||""),[status,updateStatus]=useState(route.status||"all"),[create,setCreate]=useState(false),[customerForm,setCustomerForm]=useState(false),[catalogSeed,setCatalogSeed]=useState<Row|null>(null);
  const [lastSync,setLastSync]=useState(""),[syncError,setSyncError]=useState(""),[openedOrder,setOpenedOrder]=useState<Row|null>(null);
  const hasLedger=Boolean(data);
  useEffect(()=>{
    const current=surface.current?.querySelector<HTMLElement>('.wh-tabs > button[aria-selected="true"]');
    const bar=current?.parentElement;
    if(!bar||!current||bar.scrollWidth<=bar.clientWidth)return;
    const viewport=bar.getBoundingClientRect(),tab=current.getBoundingClientRect();
    if(tab.left<viewport.left||tab.right>viewport.right)bar.scrollLeft+=tab.left-viewport.left+(tab.width-viewport.width)/2;
  },[view,hasLedger,language]);
  const setMonth=(month:string)=>{if(navigate({month},true))updateMonth(month);};
  const setView=(view:string)=>{if(navigate({view,entity:""}))updateView(view);};
  const setSelected=(entity:string)=>{if(navigate({entity}))updateSelected(entity);};
  const setSearch=(search:string)=>{updateSearch(search);navigate({search},true);};
  const setStatus=(status:string)=>{updateStatus(status);navigate({status},true);};
  useEffect(()=>{updateMonth(route.month||today().slice(0,7));updateView(route.view||(data?.actor.role?(data.actor.role==="销售"?"catalog":"orders"):""));updateSelected(route.entity||"");updateSearch(route.search||"");updateStatus(route.status||"all");},[route.month,route.view,route.entity,route.search,route.status,data?.actor.role]);
  useEffect(()=>{
    const fresh=data?.orders.find((o:Row)=>o.id===selected);
    setOpenedOrder(current=>refreshedOrder(current,selected,fresh));
  },[selected,data]);
  const [exporting,setExporting]=useState(false),[receiptOrderId,setReceiptOrderId]=useState(""),[receiptOpen,setReceiptOpen]=useState(0);
  const [orderFeedback,setOrderFeedback]=useState<OrderFeedback|null>(null);
  const download=async(mode:"all"|"month"|"filtered"|"prepare"|"outbound",target?:Row)=>{
    setExporting(true);
    const params=new URLSearchParams({mode,month,lang:language});
    if(mode==="prepare"&&target){params.set("orderId",target.id);params.set("version",String(target.version));}
    if(mode==="filtered"){params.set("view",view);params.set("status",status);params.set("search",search);}
    try{const response=await fetch(`/api/wholesale/export?${params}`,{cache:"no-store"});if(!response.ok){const result=await response.json();throw new Error(result.errorKey||result.error||"导出失败");}const blob=await response.blob();const url=URL.createObjectURL(blob),anchor=document.createElement("a");anchor.href=url;anchor.download=wholesaleDownloadName(language,mode,["month","outbound"].includes(mode)?month:today());document.body.appendChild(anchor);anchor.click();anchor.remove();window.setTimeout(()=>URL.revokeObjectURL(url),60000);setNotice(mode==="prepare"?"仓库备货单已导出，请发送仓库备货；实际交付后再登记出库。":mode==="outbound"?"已按模板导出本月实际出库明细，含业务分类汇总。":mode==="filtered"?"已导出当前筛选订单及SKU明细，请打开Excel中的订单SKU明细工作表。":mode==="all"?"全部权限内订单已导出，含客户、订单SKU、出库、结算及财务流水。":`${month}月度对账已导出，含期初与期末余额。`);}
    catch(e){setNotice(e instanceof Error?e.message:"导出失败，请稍后重试");}finally{setExporting(false);}
  };
  const retry=useRef<{key:string;id:string}|null>(null),sequence=useRef(0);
  const load=useCallback(async()=>{const generation=++sequence.current;try{const result=await responseJson(await fetch(`/api/wholesale?month=${month}`,{cache:"no-store",signal:AbortSignal.timeout(20000)}));if(generation===sequence.current){setData(result);setSyncError("");setLastSync(new Date().toLocaleTimeString());updateView((v:string)=>v||(result.actor.role==="销售"?"catalog":"orders"));}return result;}catch(e){if(generation===sequence.current)setSyncError(e instanceof Error?e.message:"更新失败");throw e;}finally{if(generation===sequence.current)setLoading(false);}},[month]);
  // The inquiry board has its own permission-scoped list, refresh timer and editor.
  // Opening an order from that board already fetches a current ledger before navigation.
  const preloadedMonth=useRef("");
  useEffect(()=>{
    if(!independent){
      if(preloadedMonth.current!==month)void load().catch(e=>setNotice(e.message));
      preloadedMonth.current="";
    }
    return()=>{sequence.current++;};
  },[load,independent,month]);
  useVisibleRefresh(load,15000,!independent&&!busy);
  const refreshDetail=async()=>{if(!leave())return;const fresh=await load();setOpenedOrder(fresh.orders.find((o:Row)=>o.id===selected)||null);};
  const mutate:Mutate=async(action,payload)=>{
    sequence.current++;setBusy(true);setNotice("");const key=JSON.stringify({action,...payload});if(retry.current?.key!==key)retry.current={key,id:crypto.randomUUID()};
    const feedback=(kind:OrderFeedback["kind"],message:string)=>{if(payload.orderId)setOrderFeedback({orderId:payload.orderId,kind,message});};
    feedback("pending","正在保存，请稍候…");
    try{const result=await responseJson(await fetch("/api/wholesale",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action,...payload,operationId:retry.current.id})}));retry.current=null;
      const message=action==="priceFxRefresh"?(result.reused?"已核对汇率，暂未发布更新。":"已应用最新汇率，报价按人民币基准换算。"):result.replayed?"该操作此前已保存，未重复处理。":action==="orderReturn"&&payload.offsite?"已登记仓外退货，可在其他客户订单审批时选择直转。":action==="orderOffsiteReceive"?"余货已登记返仓，原退货结算不变。":action==="orderShip"&&payload.transfer?"仓外直转已登记，未扣减仓库库存。":action==="orderApprove"&&payload.transferSources?.length?"直转货源已预留，请继续确认客户订单与放货条件。":action==="orderRevise"?"商品调整已保存，原单保留。请核对新单后继续审批。":action==="orderApprove"?"审核已通过并预留库存，请按订单下一步完成客户确认与放货核验。":action==="customerReceiptConfirm"?"客户收货已确认，库存及回款不变。":action==="customerReceiptRevoke"?"收货标记已撤销，原确认记录已保留。":action==="orderCreate"?"出库申请已提交，请在全部订单查看；审批前不预留库存。":action.startsWith("price")?"报价操作已保存，请查看最新状态。":"已保存。库存、订单和结算状态已更新。";
      setNotice(message);feedback("success",message);
      try{const fresh=await load();
        if(action==="orderCreate"&&fresh.orders.some((o:Row)=>o.id===result.id&&waitingForPrice(o)))
          setNotice("订单已提交。财务核价后将自动关联原单，无需重新填写。");
        if(["orderRevise","orderResubmit"].includes(action)){setSelected(result.id);setOpenedOrder(fresh.orders.find((o:Row)=>o.id===result.id)||null);setOrderFeedback({orderId:result.id,kind:"success",message});}else if(payload.orderId===selected)setOpenedOrder(fresh.orders.find((o:Row)=>o.id===selected)||null);await onChanged();}catch{const message="操作已保存，列表刷新暂时失败，请点击刷新核对。";setNotice(message);feedback("success",message);}return true;
    }catch(e){
      const message=e instanceof Error?e.message:"保存失败，请保留填写内容后重试";
      setNotice(message);feedback("error",message);
      if(action==="orderCreate")setOrderFeedback({orderId:"",kind:"error",message});
      // A concurrent reservation may have changed the limits since the last poll.
      if(e instanceof Error&&"status" in e&&e.status===409&&["orderCreate","orderResubmit","orderRevise","orderApprove"].includes(action)){
        void load().catch(()=>{});
      }
      return false;
    }finally{setBusy(false);}
  };
  const actor=independent?workspaceActor:data?.actor||workspaceActor;
  const canSeeLeads=actor.role==="管理员"||actor.role==="销售"&&(!actor.site||actor.site==="印尼")||actor.role==="运营"&&actor.site==="印尼";
  const kpi=workspaceActor.role==='管理员'||(workspaceActor.role==='销售'&&workspaceActor.site==='印尼');
  const chat=actor.role==="管理员"||actor.role==="销售"&&(!actor.site||actor.site==="印尼");
  const pay=canSeeLeads||actor.role==="财务"&&actor.financeMode!=="scoped";
  const ship=pay||actor.role==="供应链"||actor.role==="海运"&&actor.executionCapabilities?.includes("dispatch");
  const issueCount=independent?undefined:data?.checks.issues.length;
  const tabs=<div className="wh-tabs" role="tablist" aria-label={t("线下批发视图")}>
    {[
      ["catalog","库存与批发报价"],
      ...(kpi?[["kpi","销售绩效 KPI"]]:[]),
      ...(canSeeLeads?[["leads","网站询盘"]]:[]),
      ...(chat?[["whatsapp","WhatsApp"]]:[]),
      ...(pay?[["xendit","在线收款"]]:[]),
      ...(ship?[["biteship","物流与取件"]]:[]),
      ...(["管理员","财务","供应链","销售"].includes(actor.role)?[["field","外勤与贡献"]]:[]),
      ["orders","全部订单"],["completed","完成订单"],["customers","客户档案"],
      ["dashboard","月度销售看板"],["finance","财务月度对账"],
      ["checks",t("业务检查")+(issueCount?" · "+issueCount:"")],
    ].map(([id,label])=><button role="tab" aria-selected={view===id} key={id} className={view===id?"active":""}
      onClick={()=>{if(!leave())return;setView(id);setReceiptOrderId("");updateSelected("");setCreate(false);setOrderFeedback(null);setNotice("");}}>{t(label)}</button>)}
  </div>;
  if(route.view==="kpi"){
    return <div className="wholesale" ref={surface} lang={language==="id"?"id":"zh-CN"} onInvalid={validate} onInput={clearValidation}>
      <div className="wh-language-row"><WholesaleLanguageSwitch/></div>{tabs}
      <Suspense fallback={<p role="status">{t("正在读取销售绩效…")}</p>}>
        {kpi?<FieldKpi key={month} month={month} setMonth={setMonth} openField={()=>setView("field")}/>:<p role="alert">{t("当前账号没有执行此操作的权限")}</p>}
      </Suspense>
    </div>;
  }
  if(route.view==="xendit"||route.view==="biteship"){
    return <div className="wholesale" ref={surface} lang={language==="id"?"id":"zh-CN"}>
      <div className="wh-language-row"><WholesaleLanguageSwitch/></div>{tabs}
      <Suspense fallback={<p role="status">{t("正在读取批发订单…")}</p>}>
        {route.view==="xendit"&&pay?<Xendit key={route.entity||'all'} orderId={route.entity||undefined}/>:route.view==="biteship"&&ship?<Biteship key={route.entity||'all'} month={month} orderId={route.entity||undefined}/>:<p role="alert">{t("当前账号没有执行此操作的权限")}</p>}
      </Suspense>
    </div>;
  }
  if(leadView){
    const openOrder=async(entity:string,lead?:Row)=>{
      if(!leave())return;
      const request=load(),generation=sequence.current;
      const fresh=await request;
      if(generation!==sequence.current)return;
      if(entity&&!fresh.orders.some((o:Row)=>o.id===entity))throw Error(language==="id"?"Pesanan tidak tersedia. Hubungi administrator.":"订单不可访问，请管理员核对客户归属");
      if(!navigate({view:"orders",entity}))return;
      preloadedMonth.current=month;
      setCatalogSeed(lead?{customerId:lead.customer_id,websiteLeadId:lead.id,externalId:lead.external_id}:null);
      updateView("orders");updateSelected(entity);setCreate(Boolean(lead));
      setReceiptOrderId("");setOrderFeedback(null);setNotice("");
    };
    return <div className="wholesale" ref={surface} lang={language==="id"?"id":"zh-CN"} onInvalid={validate} onInput={clearValidation}>
      {tabs}
      {canSeeLeads?<WebsiteLeads initialId={route.entity||''} actor={workspaceActor} onOrder={lead=>openOrder("",lead)} onOpenOrder={id=>openOrder(id)}/>:
        <p role="alert">{t("当前账号没有执行此操作的权限")}</p>}
    </div>;
  }
  if(!data)return <div className="wholesale" lang={language==="id"?"id":"zh-CN"}><WholesaleLanguageSwitch/><h3>{t("印尼线下批发")}</h3><p role="status">{loading?t("正在读取批发订单…"):t(notice)}</p><button className="btn" onClick={()=>load().catch(e=>setNotice(e.message))}>{t("重新读取")}</button></div>;
  const can=(p:string)=>hasPermission(actor.role,p)||(actor.role==="海运"&&actor.executionCapabilities?.includes("dispatch")&&p==="wholesale.ship"),d=data.dashboard;
  const order=openedOrder?.id===selected?openedOrder:null,receiptOrder=data.orders.find((o:Row)=>o.id===receiptOrderId);
  const filtered=filterWholesaleOrders(data.orders,{view,status,search});
  const cards=[["本月确认销售额",money(d.salesAmount)],[d.transferQty?"本月交付件数":"本月出库件数",fmt(d.quantity)],["本月客户 / SKU",`${d.customerCount} / ${d.skuCount}`],["本月回款",money(d.cashReceived)],["当前合同待收款",money(d.currentOutstanding)],["当前合同待退款",money(d.currentRefundDue)]];
  const exportOrders=()=>{const columns=["序号","订单号","订单日期","完成发货时间（印尼西部）","客户编号","客户","联系人","电话","城市","收货地址","销售负责人","SKU种类数","订单件数","已发件数","订单金额IDR","确认销售额IDR","退货金额IDR","净销售额IDR","按已出库待收款IDR","按已出库结算状态","合同待收款IDR","净回款IDR","回款状态","是否需开票","有效开票金额IDR","开票状态","履约状态"];
    const content=[columns.map(c=>t(c)),...filtered.map((o:Row,i:number)=>[i+1,o.order_no,o.business_date,stamp(o.completed_at),o.customer.code,o.customer.name,o.customer.contact,o.customer.phone,o.customer.city,o.customer.address,o.sales_name,o.items.length,o.total_qty,o.items.reduce((s:number,r:Row)=>s+r.shipped_qty,0),o.total_amount,o.financial.salesAmount,o.financial.returnAmount,o.financial.netSales,o.financial.receivable,t(o.financial.settlementStatus),o.outstanding,o.paid,t(o.paymentStatus),t(o.invoice_required?"是":"否"),o.invoiced,t(o.invoiceStatus),t(orderStatusLabel(o))])].map(row=>row.map((v:unknown)=>{const value=String(v??"");return `"${(/^[=+@\-\t\r]/.test(value)?"'":"")+value.replaceAll('"','""')}"`;}).join(",")).join("\r\n");const url=URL.createObjectURL(new Blob(["\ufeff",content],{type:"text/csv;charset=utf-8"})),a=document.createElement("a");a.href=url;a.download=language==="id"?`Pesanan-Grosir-Terfilter-${today()}.csv`:`印尼线下批发订单-${today()}.csv`;a.click();URL.revokeObjectURL(url);};
  return <div className="wholesale" ref={surface} lang={language==="id"?"id":"zh-CN"} onInvalid={validate} onInput={clearValidation}>
    <div className="wh-language-row"><WholesaleLanguageSwitch/></div><div className={`wh-head ${view==="field"?"field-compact-head":""}`}><div><h3>{t("印尼线下批发")}</h3><ContextHelp title={language==='id'?'Alur pesanan':'订单流程'}>{t("销售申请 → 供应链审核 → 客户确认 → 财务放货核验 → 仓库实际出库 → 签收与结算")}</ContextHelp></div><div className="wh-actions"><label>{t("统计月份")}<input aria-label={t("统计月份")} type="month" max={today().slice(0,7)} value={month} onChange={e=>{if(e.target.value){setLoading(true);setMonth(e.target.value);}}}/></label><button className="btn" disabled={busy||loading} onClick={()=>load().catch(e=>setNotice(e.message))}>{t("刷新")}</button><button className="btn" disabled={exporting||busy||loading} onClick={()=>download("all")}>{exporting?t("正在生成Excel…"):["管理员","财务"].includes(actor.role)?t("一键导出全部订单"):t("导出负责订单")}</button>{can("wholesale.create")&&<button className="btn primary" onClick={()=>{if(!leave())return;setSelected("");setCatalogSeed(null);setCreate(!create);}}>{t("＋ 出库申请")}</button>}</div></div>
    <p className={`wh-sync ${syncError?"failed":""}`} role="status">{syncError?t("订单更新失败，当前显示上次数据")+" · "+t(syncError):t("订单每15秒自动更新")+" · "+t("最近成功读取")+" "+(lastSync||"—")}{syncError&&<button className="btn" onClick={()=>void load().catch(()=>{})}>{t("刷新")}</button>}</p>
    {notice&&<div className="wh-notice" role="status">{t(notice)}<button aria-label={t("关闭提示")} onClick={()=>setNotice("")}>×</button></div>}
    {tabs}
    {view==="finance"&&<><p className="wh-copy wh-sales-rule">{t("现金类及历史订单按实际出库计算销售额；寄售按财务确认的客户已售数量结算，出库货值不等于已售或已收款。金额单位 IDR。")}</p>
    <div className="wh-metrics">{cards.map(([label,value])=><article key={label}><span>{t(label)}</span><strong>{value}</strong>
      {label==="本月交付件数"&&<small>{t("仓库 {0} 件 · 直转 {1} 件",[fmt(d.warehouseQty),fmt(d.transferQty)])}</small>}</article>)}</div>
    </>}
    {view==="field"&&<FieldSales month={month}/> }
    {view==="whatsapp"&&!create&&(chat?<Suspense fallback={<p role="status">{t("正在读取批发订单…")}</p>}>
      <WhatsAppSales data={data} startOrder={seed=>{if(!leave())return;setCatalogSeed(seed);setSelected("");setCreate(true)}}/>
    </Suspense>:<p role="alert">{t("当前账号没有执行此操作的权限")}</p>)}
    {view==="catalog"&&!create&&<WholesaleCatalog key={selected} initialSku={selected} data={data} busy={busy} mutate={mutate} startOrder={seed=>{if(!leave())return;setCatalogSeed(seed);setSelected("");setCreate(true);}}/>}
    {create&&<CreateOrder seed={catalogSeed} data={data} busy={busy} mutate={mutate} feedback={orderFeedback?.orderId===""&&notice===orderFeedback.message?orderFeedback:null} clearError={()=>{setOrderFeedback(null);setNotice("");}} done={()=>{setCreate(false);setOrderFeedback(null);}} newCustomer={()=>{setCustomerForm(true);setView("customers");setCreate(false);}}/>}
    {order&&data.orders.find((o:Row)=>o.id===order.id)?.version!==order.version&&<p className="notice warn" role="status">{t("此订单已有更新，填写内容已保留。请核对最新版本后再操作。")}<button className="btn" onClick={()=>void refreshDetail().catch(e=>setNotice(e.message))}>{t("读取最新订单")}</button></p>}
    {selected&&!order&&<p className="notice warn">{t("当前权限内未找到该订单，请刷新核对。")}</p>}
    {order&&<OrderDetail key={`${order.id}-${order.version}`} order={order} data={data} busy={busy} mutate={mutate} close={()=>{if(!leave())return;setSelected("");setOrderFeedback(null);setNotice("");}} refresh={refreshDetail} notice={setNotice} exporting={exporting} download={()=>download("prepare",order)} feedback={orderFeedback?.orderId===order.id?orderFeedback:null}/>}
    {receiptOrder&&<><OrderActionFeedback feedback={orderFeedback?.orderId===receiptOrder.id?orderFeedback:null}/><CustomerReceipts key={`${receiptOrder.id}-${receiptOpen}`} order={receiptOrder} actor={actor} busy={busy} mutate={mutate} focus close={()=>setReceiptOrderId("")}/></>}
    {view==="orders"&&!create&&<OffsiteLedger lots={data.offsiteLots}/>}
    {(view==="orders"||view==="completed")&&<Panel title={view==="completed"?t("已完成发货的订单"):t("订单台账")} action={<details className="wh-export-menu"><summary className="btn">{t("导出明细")}</summary><div><button className="btn" disabled={exporting||busy||loading||!filtered.length} onClick={()=>download("filtered")}>{t("导出订单及SKU明细Excel")}</button><button className="btn" disabled={exporting||busy} onClick={()=>download("outbound")}>{t("导出本月出库明细（模板）")}</button><button className="btn" disabled={busy||loading||!filtered.length} onClick={exportOrders}>{t("导出汇总CSV（无SKU）")}</button></div></details>}>
      <div className="wh-actions">{can("wholesale.approve")&&<button className="btn" onClick={()=>setStatus("pending")}>{t("待我审核")}</button>}</div><p className="wh-copy">{t("Excel含订单总表和逐项SKU、商品、申请数量、成交单价及金额，未发货订单也可导出。CSV仅含订单汇总。")}</p>
      <div className="wh-filter"><input aria-label={t("搜索订单")} value={search} onChange={e=>setSearch(e.target.value)} placeholder={t("订单号、客户、电话、销售或 SKU")}/>{view!=="completed"&&<select aria-label={t("履约状态")} value={status} onChange={e=>setStatus(e.target.value)}><option value="all">{t("全部履约状态")}</option>{Object.entries(labels).map(([k,v])=><option key={k} value={k}>{t(v)}</option>)}</select>}<span>{filtered.length} {t("笔 · 发货完成后继续跟进回款与开票")}</span></div>
      <OrderLedger orders={filtered} busy={busy} canReceive={can("wholesale.receive")} open={o=>{if(!leave())return;setSelected(o.id);setReceiptOrderId("");setCreate(false);setOrderFeedback(null);setNotice("");window.scrollTo({top:0,behavior:"smooth"});}} receipt={o=>{if(!leave())return;setReceiptOrderId(o.id);setReceiptOpen(n=>n+1);setSelected("");setCreate(false);setOrderFeedback(null);setNotice("");}}/>

    </Panel>}
    {view==="customers"&&<><Panel title={t("印尼批发客户")} action={can("wholesale.customer")?<button className="btn primary" onClick={()=>setCustomerForm(!customerForm)}>{t("＋ 新增客户")}</button>:undefined}>{customerForm&&<CustomerForm data={data} busy={busy} mutate={mutate} done={()=>setCustomerForm(false)}/>}{["管理员","财务","销售","运营"].includes(actor.role)?<CustomerProfiles data={data} canManage={can("wholesale.customer")} refresh={load}/>:<><div className="table-wrap"><table><thead><tr><th>{t("客户编号 / 名称")}</th><th>{t("联系人 / 电话")}</th><th>{t("城市 / 收货地址")}</th><th>{t("销售负责人")}</th><th>{t("订单 / 合同待收款")}</th>{can("wholesale.customer")&&<th>{t("分销管理")}</th>}</tr></thead><tbody>{data.customers.map((c:Row)=>{const orders=data.orders.filter((o:Row)=>o.customer_id===c.id);return <tr key={c.id}><td>{c.code}<small>{c.company_short_name||c.name}</small></td><td>{c.contact}<small>{c.phone}</small></td><td>{c.city}<small>{c.address}</small></td><td>{data.users.find((u:Row)=>u.id===c.sales_user_id)?.name||"—"}</td><td>{orders.length} {t("笔")}<small>{money(orders.reduce((s:number,o:Row)=>s+o.outstanding,0))}</small></td>{can("wholesale.customer")&&<td>{(c.active||c.distributor_active)?<a className="btn" href="/?page=distribution">{t("分销管理")}</a>: "—"}</td>}</tr>;})}</tbody></table></div>{!data.customers.length&&<Empty>{t("暂无客户，请先填写真实客户资料。")}</Empty>}</>}</Panel></>}
    {view==="customers"&&can("wholesale.customer")&&<CustomerMaintenance data={data} busy={busy} mutate={mutate}/>}
    {view==="dashboard"&&<><OfflineSalesCompass data={data} asOfDate={new Date(Date.parse(data.checks.checkedAt)+7*3600000).toISOString().slice(0,10)} open={id=>{if(!leave())return;if(navigate({view:"orders",entity:id})){updateView("orders");updateSelected(id);setOpenedOrder(data.orders.find((o:Row)=>o.id===id)||null);setCreate(false);window.scrollTo({top:0,behavior:"smooth"});}}}/><details className="pc-ledger-details"><summary>{t("查看销售明细与统计口径")}</summary><Dashboard dashboard={d}/></details></>}
    {view==="finance"&&<><FinanceReconciliation report={data.finance} exporting={exporting||loading} download={()=>download("month")}/>{can("wholesale.finance")&&<><BankReceiptManager data={data} busy={busy} mutate={mutate}/><PeriodManager data={data} busy={busy} mutate={mutate} month={month}/></>}</>}
    {view==="checks"&&<><Panel title={t("自动业务检查")} action={<button className="btn" disabled={loading||busy} onClick={()=>load().catch(e=>setNotice(e.message))}>{t("重新检查")}</button>}><p className="wh-copy">{t(data.checks.scope)} · {stamp(data.checks.checkedAt)}{t("。系统核对订单合计、库存分配、发货明细、完成状态及逾期结算；管理员同时核对预留余额和实际扣库流水。")}</p>{data.checks.issues.length?<div className="table-wrap"><table><thead><tr><th>{t("订单 / SKU")}</th><th>{t("待处理事项")}</th></tr></thead><tbody>{data.checks.issues.map((i:Row,n:number)=><tr key={n}><td>{i.order}</td><td>{t(i.type)}</td></tr>)}</tbody></table></div>:<Empty>{t("当前检查未发现异常。")}</Empty>}</Panel><Panel title={t("库存与结算规则")}><ul className="wh-rules"><li>{t("首期仅使用印尼 TikTok、Shopee 的独立账面库存份额。偶数均分；单数多出1件由可用库存较多的平台承担，持平时分给 TikTok。")}</li><li>{t("单个平台不足时从另一平台补齐；合计不足则不批准。审批先锁定，实际发货才扣账面库存。待上架、隔离和在途货不能用于本次出库。")}</li><li>{t("分批发货沿用审批时保存的分配，总扣减等于实际发货总数；单号、照片或视频用于证明实际出库。")}</li><li>{t("原有销售导入可能反映实际超卖，系统保留差异并提示预留不足。先核对差异，再安排线下发货。")}</li><li>{t("线下销售按实际发货独立统计，不写成 TikTok 或 Shopee 平台订单，不再次导入扣库存。")}</li><li>{t("当前分配规则版本为 average_v1。后续虚拟库位通过调拨转入，历史订单按原扣库来源追溯。")}</li></ul></Panel></>}
    <p className="wh-footnote">{t("单价以印尼盾填写。待核价商品请填写拟成交单价。按印尼西部时间和业务日期归月，销售额、回款及开票分别记录。")}</p>
  </div>;
}

function OrderLedger({orders,busy,canReceive,open,receipt}:{orders:Row[];busy:boolean;canReceive:boolean;open:(o:Row)=>void;receipt:(o:Row)=>void}){
  const {t,fmt,money}=useWholesaleLanguage();const [page,setPage]=useState(0);
  const pages=Math.max(1,Math.ceil(orders.length/30)),current=Math.min(page,pages-1),rows=orders.slice(current*30,current*30+30);
  const actions=(o:Row)=><div className="wh-ledger-actions"><button className="btn primary" disabled={busy} onClick={()=>open(o)}>{t("查看 / 处理")}</button>{o.shipments.length>0&&<button className="btn" disabled={busy} onClick={()=>receipt(o)}>{t(o.customerReceipt.pending&&canReceive?"确认客户收货":"查看收货记录")}</button>}</div>;
  const due=(o:Row)=>proposedTotal(o)?"—":money(o.outstanding);
  const shipped=(o:Row)=>fmt(o.items.reduce((s:number,r:Row)=>s+r.shipped_qty,0));
  return <>
    <div className="table-wrap wh-ledger-desktop"><table><thead><tr>{["订单与客户","业务类型","发货件数","确认销售额 / 订单货值","订单回款","履约","操作"].map(label=><th key={label}>{t(label)}</th>)}</tr></thead><tbody>{rows.map(o=><tr key={o.id}>
      <td><strong>{o.customer.company_short_name||o.customer.name}</strong><small>{o.order_no}</small>{Boolean(o.distributor_order)&&<small>{t("客户自助下单")}</small>}<small>{o.business_date}</small></td><td>{t(o.workflow?.mode==="credit"?"账期销售":saleTypeLabel(o.sale_type))}<small>{o.sales_name} · {o.items.length} {t("种 SKU")}</small></td>
      <td>{shipped(o)} / {fmt(o.total_qty)}<small>{t("已发 / 申请")}</small>{o.shipments.length>0&&<small>{t(o.customerReceipt.status)}</small>}</td>
      <td><strong>{money(o.financial.salesAmount)}</strong><small>{t(proposedTotal(o)?"暂估金额":"订单")} {money(o.total_amount)}</small></td><td><Badge value={o.paymentStatus}/><small>{t("合同待收")} {due(o)}</small><small>{t(o.invoiceStatus)}</small></td>
      <td><Badge value={o.status} order={o}/><small>{o.supply_name||t("待分配供应链")}</small></td><td>{actions(o)}</td>
    </tr>)}</tbody></table></div>
    <div className="wh-ledger-mobile">{rows.map(o=><article key={o.id}><header><div><strong>{o.customer.company_short_name||o.customer.name}</strong><small>{o.order_no}</small>{Boolean(o.distributor_order)&&<small>{t("客户自助下单")}</small>}</div><Badge value={o.status} order={o}/></header><p>{o.business_date} · {o.sales_name} · {t(o.workflow?.mode==="credit"?"账期销售":saleTypeLabel(o.sale_type))}</p><dl><div><dt>{t("发货件数")}</dt><dd>{shipped(o)} / {fmt(o.total_qty)}</dd></div><div><dt>{t("合同待收")}</dt><dd>{due(o)}</dd></div><div><dt>{t(proposedTotal(o)?"暂估金额":"订单商品金额")}</dt><dd>{money(o.total_amount)}</dd></div><div><dt>{t("订单回款")}</dt><dd>{t(o.paymentStatus)}</dd></div></dl>{o.shipments.length>0&&<p>{t(o.customerReceipt.status)}</p>}{actions(o)}</article>)}</div>
    {!orders.length&&<Empty>{t("暂无符合条件的订单。销售建立客户档案后即可提出出库申请。")}</Empty>}
    {pages>1&&<div className="report-pagination"><button className="btn" disabled={!current} onClick={()=>setPage(current-1)}>{t("上一页")}</button><span>{current+1} / {pages} · {orders.length}</span><button className="btn" disabled={current+1>=pages} onClick={()=>setPage(current+1)}>{t("下一页")}</button></div>}
  </>;
}

function CustomerForm({data,busy,mutate,done}:{data:Row;busy:boolean;mutate:Mutate;done:()=>void}){
  const {t}=useWholesaleLanguage();
  const [form,setForm]=useState({name:"",companyShortName:"",contact:"",phone:"",city:"",region:"",address:"",note:"",salesUserId:data.actor.id});
  const leave=useDirtyGuard(Boolean(form.name||form.contact||form.phone||form.city||form.region||form.address||form.note));
  return <form className="wh-form" onSubmit={async e=>{e.preventDefault();if(await mutate("customerCreate",form))done();}}><div className="wh-grid">{[["name","客户 / 公司名称"],["companyShortName","公司简称"],["contact","联系人"],["phone","电话或 WhatsApp"],["city","城市"],["region","业务区域（选填）"],["address","完整收货地址"]].map(([key,label])=><Field key={key} label={label} wide={key==="address"}><input required={key!=="region"} maxLength={key==="region"?100:undefined} value={form[key as keyof typeof form]} onChange={e=>setForm({...form,[key]:e.target.value})}/></Field>)}{data.actor.role==="管理员"&&<Field label={t("销售负责人")}><select value={form.salesUserId} onChange={e=>setForm({...form,salesUserId:e.target.value})}>{data.users.filter((u:Row)=>["管理员","销售","运营"].includes(u.role)).map((u:Row)=><option key={u.id} value={u.id}>{u.name} · {t(u.role)}</option>)}</select></Field>}<Field label={t("客户备注")}><input value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></Field></div><div className="wh-actions"><button className="btn primary" disabled={busy}>{t("保存客户")}</button><button className="btn" type="button" onClick={()=>{if(leave())done()}}>{t("关闭")}</button></div></form>;
}

type DraftLine={sku:string;qty:string;unitPrice:string;productColor:string;productSize:string;priceRequestId:string;priceVersion?:number};
const blankLine=(qty="1"):DraftLine=>({sku:"",qty,unitPrice:"",productColor:"",productSize:"",priceRequestId:""});

function CreateOrder({data,busy,mutate,done,newCustomer,seed,feedback,clearError}:{feedback?:OrderFeedback|null;clearError?:()=>void;seed?:Row|null;data:Row;busy:boolean;mutate:Mutate;done:()=>void;newCustomer:()=>void}){
  const {t,money,language}=useWholesaleLanguage(),tr=(zh:string,id:string)=>language==="id"?id:zh;
  const draft=useLocalDraft(data.actor.id,"wholesale-order",()=>({form:{customerId:"",websiteLeadId:"",websiteInquiryId:"",businessDate:today(),paymentTerms:"prepaid",settlementMode:"prepaid",contractReference:"",saleType:"",businessCode:"",dueDate:"",invoiceRequired:false,note:""},items:[blankLine("5")]}),value=>validOrderDraft(value));
  const {form,items}=draft.value;
  const setForm=(form:typeof draft.value.form)=>draft.setValue(value=>({...value,form}));
  const setItems=(next:typeof items|((items:typeof draft.value.items)=>typeof draft.value.items))=>{
    if(feedback)clearError?.();
    draft.setValue(value=>({...value,items:typeof next==="function"?next(value.items):next}));
  };
  const leave=useDirtyGuard(Boolean(form.customerId||form.saleType||form.note||items.some(r=>r.sku||r.unitPrice)||items.length>1));

  const catalog=new Map<string,Row>(data.catalog?.products.map((p:Row)=>[p.sku,p]));
  const standardLine=(line:DraftLine)=>{
    const price=catalog.get(line.sku)?.price;
    return {...line,unitPrice:String(price?.standardPrice||""),priceVersion:price?.status==="published"?price.version:undefined,priceRequestId:""};
  };
  const update=(index:number,key:string,value:string)=>setItems(items.map((r,i)=>{
    if(i!==index)return r;
    if(key==="sku")return standardLine({...r,sku:value});
    if(key==="unitPrice")return {...r,unitPrice:value,priceRequestId:"",priceVersion:undefined};
    return {...r,[key]:value};
  }));
  const total=items.reduce((s,r)=>s+Number(r.qty)*Number(r.unitPrice),0),skuLimit=data.skus.length;
  const selectedSkus=new Set(items.map(r=>r.sku));
  const needsQuote=items.filter(r=>r.sku&&!r.priceRequestId&&catalog.get(r.sku)?.price?.status!=="published");
  const pendingSkus=new Set(needsQuote.map(line=>line.sku));
  const validPrice=(line:DraftLine)=>Number.isSafeInteger(Number(line.unitPrice))&&Number(line.unitPrice)>0;
  const incompletePrice=needsQuote.some(line=>!validPrice(line));
  const quoteLine=(line:DraftLine)=><p key={line.sku}>{line.sku} · {t(quoteReason(catalog.get(line.sku)?.price?.status))}</p>;
  const stale=(line:DraftLine)=>{
    const price=catalog.get(line.sku)?.price;
    return !line.priceRequestId&&line.priceVersion!==undefined&&price?.status==="published"&&
      (line.priceVersion!==price.version||Number(line.unitPrice)!==price.standardPrice);
  };
  const changed=items.filter(stale);
  const limits=items.map(r=>orderStockLimit(catalog.get(r.sku),form.customerId));
  const shortages=items.flatMap((r,i)=>r.sku&&(!limits[i]||Number(r.qty)>limits[i])?[i]:[]);
  const blocked=busy||!skuLimit||changed.length>0||shortages.length>0;
  return <Panel title={t("销售出库申请")} action={<button className="btn" onClick={()=>{if(leave())done()}}>{t("关闭")}</button>}><form className="wh-form" onChange={feedback?clearError:undefined} onSubmit={async e=>{e.preventDefault();if(blocked||incompletePrice)return;if(await mutate("orderCreate",{...form,site:"印尼",items})){draft.clear();done();}}}>{seed?.whatsappItems&&<div className="wh-catalog-seed"><p>WhatsApp · {seed.whatsappItems.length} SKU · {t("报价带入将替换当前草稿的商品明细，请先核对客户。")}</p>
      <button type="button" className="btn" onClick={()=>{
        if(!data.customers.some((c:Row)=>c.id===seed.customerId&&c.active&&(data.actor.role==="管理员"||c.sales_user_id===data.actor.id))||
           seed.whatsappItems.some((line:DraftLine)=>{const price=catalog.get(line.sku)?.price;return price?.status!=="published"||price.version!==line.priceVersion||Number(line.unitPrice)!==price.standardPrice})){
          window.alert(t("原报价已失效或客户不在当前范围，请重新报价"));return
        }
        draft.setValue(value=>({...value,form:{...value.form,customerId:seed.customerId,websiteLeadId:seed.websiteLeadId||"",websiteInquiryId:seed.websiteInquiryId||"",note:seed.note||""},items:seed.whatsappItems}));
      }}>{t("带入 WhatsApp 报价并替换当前草稿明细")}</button></div>}{seed?.websiteLeadId&&!seed?.whatsappItems&&<div className="wh-catalog-seed"><p>{t("网站询盘")} {seed.externalId} · {t("请核对客户后带入，商品与报价需单独填写。")}</p><button type="button" className="btn" onClick={()=>setForm({...form,customerId:seed.customerId,websiteLeadId:seed.websiteLeadId,websiteInquiryId:seed.externalId})}>{t("带入询盘客户")}</button></div>}{form.websiteLeadId&&<p className="notice">{t("关联网站询盘")}: {form.websiteInquiryId} <button className="btn" type="button" onClick={()=>setForm({...form,websiteLeadId:"",websiteInquiryId:""})}>{t("解除关联")}</button></p>}{seed?.sku&&<div className="wh-catalog-seed"><p><SkuLabel sku={seed.sku}/> · {money(seed.unitPrice)} · {t("报价带入将替换当前草稿的商品明细，请先核对客户。")}</p><button type="button" className="btn" onClick={()=>draft.setValue(value=>({...value,form:{...value.form,customerId:seed.customerId||value.form.customerId,websiteLeadId:"",websiteInquiryId:""},items:[{sku:seed.sku,qty:String(seed.qty),unitPrice:String(seed.unitPrice),productColor:"",productSize:"",priceRequestId:seed.priceRequestId||"",priceVersion:seed.priceRequestId?undefined:seed.priceVersion}]}))}>{t("带入选定报价")}</button></div>}<p className={draft.error?"notice warn":"wh-copy"} role="status">{draft.error?t(draft.error):t("草稿已保存到本机，仅当前账号可恢复")+" · "+draft.saved}</p><div className="wh-grid"><Field label={t("客户")}><select required value={form.customerId} onChange={e=>setForm({...form,customerId:e.target.value,websiteLeadId:"",websiteInquiryId:""})}><option value="">{t("选择客户")}</option>{data.customers.filter((c:Row)=>data.actor.role==="管理员"||c.sales_user_id===data.actor.id).map((c:Row)=><option key={c.id} value={c.id}>{c.company_short_name||c.name} · {c.phone}</option>)}</select></Field><Field label={t("客户档案")}><button className="btn" type="button" onClick={()=>{if(leave())newCustomer()}}>{t("新增客户")}</button></Field><Field label={t("订单日期")}><input required type="date" max={today()} value={form.businessDate} onChange={e=>setForm({...form,businessDate:e.target.value})}/></Field><Field label={t("业务类型")}><select required value={form.saleType} onChange={e=>setForm({...form,saleType:e.target.value,paymentTerms:e.target.value==="consignment"?"credit":"prepaid",settlementMode:e.target.value==="consignment"?"consignment":"prepaid"})}><option value="">{t("请选择业务类型")}</option>{Object.entries(SALE_TYPES).map(([value,label])=><option key={value} value={value}>{t(label)}</option>)}</select></Field><Field label={t("业务代码")}><input maxLength={40} value={form.businessCode} onChange={e=>setForm({...form,businessCode:e.target.value})} placeholder={t("可选，填写已约定的业务代码")}/></Field><Field label={t("结算方式")}><select value={form.settlementMode||"prepaid"} onChange={e=>setForm({...form,settlementMode:e.target.value,paymentTerms:e.target.value==="prepaid"?"prepaid":"credit",saleType:e.target.value==="consignment"?"consignment":form.saleType==="consignment"?"cash":form.saleType})}><option value="prepaid">{t("先款后货")}</option><option value="credit">{t("赊销")}</option><option value="consignment">{t("寄卖")}</option></select></Field><Field label={t("合同 / 确认依据")}><input value={form.contractReference||""} onChange={e=>setForm({...form,contractReference:e.target.value})}/></Field>{(form.settlementMode||"prepaid")!=="prepaid"&&<Field label={t("约定回款 / 对账日期")}><input required type="date" min={form.businessDate} value={form.dueDate} onChange={e=>setForm({...form,dueDate:e.target.value})}/></Field>}<Field label={t("客户是否需要开票")}><select value={String(form.invoiceRequired)} onChange={e=>setForm({...form,invoiceRequired:e.target.value==="true"})}><option value="false">{t("不需要")}</option><option value="true">{t("需要")}</option></select></Field></div>
    <TableImport kind="order" busy={busy} maxRows={skuLimit} templateRows={data.skus.map((s:Row)=>({sku:s.sku,qty:"",unitPrice:""}))} description="每个文件对应当前客户的一张出库申请，SKU数量以系统已建档数量为上限；同一SKU合并为一行，核对客户和账期后再提交审批。" onApply={rows=>{if(rows.length>skuLimit)throw Error(`每单SKU数量不能超过系统已建档的${skuLimit}个SKU`);for(const row of rows)if(!data.skus.some((s:Row)=>s.sku===row.sku))throw Error(`第${row._row}行：SKU ${row.sku} 未建档`);setItems(rows.map(row=>({sku:row.sku,qty:String(row.qty),unitPrice:String(row.unitPrice),productColor:String(row.productColor||""),productSize:String(row.productSize||""),priceRequestId:""})));return true;}}/>
    <div className="table-wrap wh-order-lines"><table>
      <thead><tr><th>{t("SKU / 商品")}</th><th>{t("件数")}</th><th>{t("成交单价 IDR")}</th><th>{t("金额")}</th><th>{tr("可申请数量","Batas pengajuan")}</th><th/></tr></thead>
      <tbody>{items.map((r,i)=>{
        const p=catalog.get(r.sku),short=Boolean(r.sku&&(!limits[i]||Number(r.qty)>limits[i]));
        return <tr key={i} data-short={short}>
          <td>
            <select aria-label={t("第{0}行SKU",[i+1])} required value={r.sku} onChange={e=>update(i,"sku",e.target.value)}>
              <option value="">{t("选择 SKU")}</option>
              {data.skus.map((s:Row)=><option key={s.sku} value={s.sku} disabled={s.sku!==r.sku&&selectedSkus.has(s.sku)}>{s.sku} · {s.name}</option>)}
            </select>
            <div className="wh-order-variant">
              <input aria-label={t("第{0}行颜色",[i+1])} placeholder={t("产品颜色（可选）")} maxLength={80} value={r.productColor} onChange={e=>update(i,"productColor",e.target.value)}/>
              <input aria-label={t("第{0}行尺寸",[i+1])} placeholder={t("产品尺寸（可选）")} maxLength={80} value={r.productSize} onChange={e=>update(i,"productSize",e.target.value)}/>
            </div>
          </td>
          <td data-label={t("件数")}>
            <input id={"wh-order-qty-"+i} aria-label={t("第{0}行数量",[i+1])} aria-invalid={short} aria-describedby={r.sku?"wh-stock-cap-"+i:undefined}
              type="number" min="1" step="1" required value={r.qty} onChange={e=>update(i,"qty",e.target.value)}/>
          </td>
          <td data-label={t("成交单价 IDR")}>
            <input aria-label={t("第{0}行单价",[i+1])} type="number" min="1" step="1" required value={r.unitPrice} onChange={e=>update(i,"unitPrice",e.target.value)} aria-describedby={pendingSkus.has(r.sku)?"proposed-price-"+i:undefined}/>
            {pendingSkus.has(r.sku)&&<small id={"proposed-price-"+i}>{t("拟成交单价 IDR")} · {t(quoteReason(p?.price?.status))}</small>}
            {r.sku&&<small>{r.priceRequestId?t("使用客户特批价"):p?.price?.status==="published"?t("最低报价")+" "+money(p.price.minimumPrice):t("待财务核价")}</small>}
            {!r.priceRequestId&&p?.price?.status==="published"&&validPrice(r)&&Number(r.unitPrice)<p.price.minimumPrice&&<small className="wh-warning">{t("需价格例外审核")}</small>}
          </td>
          <td data-label={t("金额")}>{validPrice(r)&&Number(r.qty)>0?money(Number(r.qty)*Number(r.unitPrice)):"—"}</td>
          <td id={"wh-stock-cap-"+i}>{r.sku?<OrderStockLine sku={r.sku} qty={r.qty} customerId={form.customerId} product={p} busy={busy} onAdjust={qty=>update(i,"qty",qty)}/>:"—"}</td>
          <td>{(items.length>1||short)&&<button className="btn" disabled={busy} type="button" onClick={()=>setItems(items.length===1?[blankLine()]:items.filter((_,n)=>n!==i))}>{t("移除")}</button>}</td>
        </tr>;
      })}</tbody>
    </table></div>
    <div className="wh-actions"><button type="button" className="btn" disabled={busy||items.length>=skuLimit} onClick={()=>setItems(current=>current.length<skuLimit?[...current,blankLine()]:current)}>＋ SKU</button><span role="status">{t("订单明细 {0} / {1} 行；同一 SKU 只需填写一行。",[items.length,skuLimit])}</span><strong>{t(needsQuote.length?"暂估金额":"订单商品金额")} {incompletePrice?"—":money(total)}</strong></div><Field label={t("销售备注及开票抬头资料")} wide><textarea value={form.note} onChange={e=>setForm({...form,note:e.target.value})} placeholder={t("收货要求、约定账期；需开票时填写抬头等资料")}/></Field><p className="wh-copy">{t("同一订单使用一种结算方式。供应链核对并预留库存后由销售确认客户意见；先款后货须财务确认实际到账，才能签发出库指令。")}</p>
    {needsQuote.length>0&&<div className="wh-catalog-price-review" role="status" style={{overflowWrap:"anywhere"}}>
      <strong>{t("{0} 个 SKU 待财务核价",[needsQuote.length])}</strong>
      {needsQuote.slice(0,3).map(quoteLine)}
      {needsQuote.length>3&&<details><summary>{t("查看其余 {0} 个 SKU",[needsQuote.length-3])}</summary>
        {needsQuote.slice(3).map(quoteLine)}
      </details>}
      {incompletePrice&&<p>{t("请填写大于零的拟成交单价，按整数印尼盾填写。")}</p>}
      {!shortages.length&&<p>{t("可整单提交。财务核价期间，供应链可先核对其他商品库存。核价后自动关联原单，保留拟成交单价。")}</p>}
    </div>}
    {changed.length>0&&<div className="notice warn" role="alert">
      <strong>{t("草稿中的标准报价已更新，请核对后再提交")}</strong>
      {changed.map(line=><p key={line.sku}><SkuLabel sku={line.sku}/> · {money(Number(line.unitPrice))} → {money(catalog.get(line.sku)?.price.standardPrice)}</p>)}
      <button className="btn" type="button" disabled={busy} onClick={()=>setItems(items.map(line=>stale(line)?standardLine(line):line))}>{t("使用最新标准价")}</button>
    </div>}
    {feedback&&!shortages.length&&<OrderActionFeedback feedback={feedback}/>}
    {shortages.length>0&&<div className="wh-order-shortages" role="alert">
      <strong>{tr(`${shortages.length} 行库存不足或待核实，请调整后再提交`,`Stok kurang atau belum terverifikasi pada ${shortages.length} baris. Sesuaikan sebelum mengirim.`)}</strong>
      <button type="button" className="btn" onClick={()=>{
        const input=document.getElementById("wh-order-qty-"+shortages[0]);
        input?.scrollIntoView({block:"center"});input?.focus({preventScroll:true});
      }}>{tr("定位到","Lihat")} {items[shortages[0]].sku}</button>
    </div>}
    <button className="btn primary" type="submit" disabled={blocked}>{t(needsQuote.length?"提交整单并送核价":"提交出库申请")}</button></form></Panel>;
}

function PendingOrderRevision({order,data,busy,mutate,close}:{order:Row;data:Row;busy:boolean;mutate:Mutate;close:()=>void}){
  const {t,money}=useWholesaleLanguage();
  const [items,setItems]=useState<{itemId:string;qty:string}[]>(()=>order.items.map((i:Row)=>({itemId:i.id,qty:String(i.qty)}))),[reason,setReason]=useState("");
  const changed=items.some(i=>Number(i.qty)!==order.items.find((o:Row)=>o.id===i.itemId).qty);
  useDirtyGuard(changed||Boolean(reason));
  const total=items.reduce((s,i)=>s+Number(i.qty)*order.items.find((o:Row)=>o.id===i.itemId).unit_price,0);
  return <form className="wh-form" onSubmit={async e=>{e.preventDefault();await mutate("orderRevise",{orderId:order.id,version:order.version,reason,items});}}>
    <div className="table-wrap"><table><thead><tr><th>{t("SKU / 商品")}</th><th>{t("原申请件数")}</th><th>{t("调整后件数")}</th><th>{t("两平台当前可用")}</th><th>{t("操作")}</th></tr></thead><tbody>{items.map((i,index)=>{const original=order.items.find((o:Row)=>o.id===i.itemId),stock=(data.stock||[]).filter((r:Row)=>r.sku===original.sku);return <tr key={i.itemId}><td><SkuLabel sku={original.sku}/><small>{money(original.unit_price)}</small></td><td>{original.qty}</td><td><input aria-label={`${original.sku} ${t("调整后件数")}`} type="number" required min="0" max={original.qty} step="1" value={i.qty} onChange={e=>setItems(current=>current.map((r,n)=>n===index?{...r,qty:e.target.value}:r))}/>{i.qty==="0"&&<small>{t("将从新单移除")}</small>}</td><td>{stock.length?stock.reduce((s:number,r:Row)=>s+Math.max(0,Number(r.qty)-Number(r.reserved_qty)),0):t("待核实")}</td><td><button type="button" className="btn" disabled={busy} onClick={()=>setItems(current=>current.map((r,n)=>n===index?{...r,qty:i.qty==="0"?String(original.qty):"0"}:r))}>{t(i.qty==="0"?"恢复":"移除")}</button></td></tr>;})}</tbody></table></div>
    <Field label={t("商品调整原因")} wide><textarea required minLength={4} maxLength={600} value={reason} onChange={e=>setReason(e.target.value)} placeholder={t("例如：缺货商品暂不下单，已与销售核对")}/></Field>
    <p>{t("调整后商品金额")}：<strong>{money(total)}</strong></p><p className="wh-copy">{t("保存后原单标记取消，生成关联的新单。客户、成交单价和业务类型保持不变；新单仍须核对库存及财务审批。")}</p>
    <div className="wh-actions"><button className="btn primary" disabled={busy||!changed||reason.trim().length<4||!items.some(i=>Number(i.qty)>0)}>{t("保存调整并生成待审批新单")}</button><button type="button" className="btn" disabled={busy} onClick={close}>{t("取消修改")}</button></div>
  </form>;
}

export function OrderDetail({order:o,data,busy,mutate,close,refresh,notice,feedback,download,exporting=false}:{order:Row;data:Row;busy:boolean;mutate:Mutate;close:()=>void;refresh:()=>Promise<void>;notice:(s:string)=>void;feedback?:OrderFeedback|null;download?:()=>void;exporting?:boolean}){
  const {t,language,money}=useWholesaleLanguage();
  const actor=data.actor,can=(p:string)=>hasPermission(actor.role,p)||(actor.role==="海运"&&actor.executionCapabilities?.includes("dispatch")&&p==="wholesale.ship"),base={orderId:o.id,version:o.version};
  const [supply,setSupply]=useState(o.supply_user_id||data.users.find((u:Row)=>u.role==="供应链")?.id||""),[reason,setReason]=useState(""),[stockConfirmed,setStockConfirmed]=useState(false),[priceExceptionConfirmed,setPriceExceptionConfirmed]=useState(false),[showFinance,setShowFinance]=useState(false),[showReturn,setShowReturn]=useState(false),[legacyType,setLegacyType]=useState(""),[proofEntryId,setProofEntryId]=useState(""),[showRevision,setShowRevision]=useState(false);
  useDirtyGuard(Boolean(reason||stockConfirmed||showFinance||showReturn||legacyType));
  const duplicateReturns=duplicateReturnRows(o.returns);
  const missingQuote=waitingForPrice(o)||(o.pricingReview||[]).some((r:Row)=>!r.specialApproved&&r.status!=="published");
  const priceException=(o.pricingReview||[]).some((r:Row)=>r.exception&&r.status==="published");
  const proofTarget=useRef<HTMLDivElement>(null),proofEntry=o.entries.find((r:Row)=>r.id===proofEntryId);
  useEffect(()=>{if(proofEntryId)proofTarget.current?.scrollIntoView({block:"start",behavior:"smooth"});},[proofEntryId]);
  const ownApproval=o.creator_id===actor.id||(o.service_user_id||o.sales_user_id)===actor.id;
  const active=["approved","packing","partial"].includes(o.status);
  const invoiceExcess=excessInvoice(o);
  return <Panel title={`${o.order_no} · ${t(orderStatusLabel(o))}`} action={<button className="btn" onClick={close}>{t("收起")}</button>}>
    <div className="wh-detail"><div><strong>{o.customer.company_short_name||o.customer.name}</strong>{Boolean(o.distributor_order)&&<p>{t("客户自助下单")}</p>}<p>{o.customer.contact} · {o.customer.phone}</p><p>{o.customer.city} · {o.customer.address}</p><p>{t("销售：")}{o.sales_name} {t("供应链：")}{o.supply_name||t("待分配")}</p></div><div><strong>{proposedTotal(o)&&t("暂估金额")+" "}{money(o.total_amount)}</strong><p>{t(o.workflow?.mode==="credit"?"账期销售":saleTypeLabel(o.sale_type))}</p><p>{o.sale_type==="consignment"?t("客户实际售出后结算"):o.payment_terms==="prepaid"?t("先款后货"):t("赊销，到期日 {0}",[o.due_date])}</p><p>{t("净回款")}{money(o.paid)} {t("合同待收")} {proposedTotal(o)?"—":money(o.outstanding)} {t("待退款")}{money(o.refundDue)}</p><p>{t("确认销售额")}{money(o.financial.salesAmount)} {t("· 已出库待收")}{money(o.financial.receivable)}</p><p>{t("开票：")}{t(o.invoiceStatus)} {t("有效金额")}{money(o.invoiced)}</p>
      {invoiceExcess>0&&<p className="wh-warning">{t("待冲销")} {money(invoiceExcess)}</p>}</div></div>
    {missingQuote&&<div className="wh-catalog-price-review" role="status" style={{overflowWrap:"anywhere"}}>
      <strong>{t("待财务核价")} · {o.pendingPriceSkus?.join(" / ")}</strong>
      <p>{t("供应链可先核对已有报价的商品。核价完成前不锁库、不放行，无需重新下单。")}</p>
    </div>}
    {o.status==="pending"&&o.priceResolvedSkus?.length>0&&<p className="wh-copy" role="status" style={{overflowWrap:"anywhere"}}>
      {t("新报价已关联原单，拟成交单价不变")} · {o.priceResolvedSkus.join(" / ")}
    </p>}
    {(active||o.status==='completed')&&<div className="wh-actions">
      {active&&['销售','运营','财务','管理员'].includes(actor.role)&&<a className="btn" href={'/?'+new URLSearchParams({page:'wholesale',view:'xendit',entity:o.id})}>{t("在线收款")} ↗</a>}
      <a className="btn" href={'/?'+new URLSearchParams({page:'wholesale',view:'biteship',entity:o.id,month:o.business_date?.slice(0,7)||''})}>{t("物流与取件")} ↗</a>
    </div>}
    {!o.workflow&&active&&["管理员","财务","供应链"].includes(actor.role)&&<div className="wh-action-box"><h5>{t("下一步：通知仓库备货")}</h5><p>{t("导出未发余量，发送仓库安排备货。此单不作为付款或实际出库凭证。")}</p><button className="btn primary" disabled={busy||exporting} onClick={download}>{t("导出仓库备货单Excel")}</button></div>}
    {o.cancelled_amount>0&&<p className="wh-copy">{t("已取消未发商品金额")}{money(o.cancelled_amount)}{t("；剩余有效应收")}{money(o.payable)}。</p>}
    {o.note&&<p className="wh-copy">{t("销售备注：")}{o.note}</p>}{o.decision_note&&<p className="wh-copy">{t("审批 / 调整说明：")}{o.decision_note}</p>}
    <div className="table-wrap"><table><thead><tr><th>{t("SKU / 商品")}</th><th>{t("单价")}</th><th>{t("申请 / 已发 / 已退")}</th><th>{t("审批锁定来源")}</th></tr></thead><tbody>{o.items.map((i:Row)=>{
      const direct=(o.transfers||[]).find((r:Row)=>r.itemId===i.id);
      return <tr key={i.id}><td><SkuLabel sku={i.sku}/><small>{i.name}</small><small>{i.product_color||t("未维护")} / {i.product_size||t("未维护")}</small></td><td>{money(i.unit_price)}</td><td>{i.qty} / {i.shipped_qty} / {i.returned_qty}</td><td>{direct?<><small>{t("仓外直转 {0} 件 · 已交接 {1} 件",[direct.qty,direct.shipped])}</small>
       {i.qty>direct.qty&&<small>{t("仓库发货 {0} 件 · 已出库 {1} 件",[i.qty-direct.qty,i.shipped_qty-direct.shipped])}</small>}</>:i.allocations.length?i.allocations.map((a:Row)=><small key={a.id}>{a.channel}{t("：总分配")}{a.qty}{t("，已出")}{a.shipped_qty}{t("，待出")}{a.qty-a.shipped_qty-a.released_qty}{t("，已退")}{a.returned_qty}</small>):t("审批后锁定")}</td></tr>;})}</tbody></table></div>
    {o.pricingReview?.length>0&&<div className="wh-catalog-price-review"><h5>{t("出库价格核对")}</h5>{o.pricingReview.map((r:Row)=><p key={r.sku}><SkuLabel sku={r.sku}/> · {money(r.unitPrice)} · {r.specialApproved?t("使用客户特批价"):r.status==="published"?t("最低报价")+" "+money(r.minimumPrice):t("待核价")} {r.exception&&<strong className="wh-warning"> · {r.status==="published"?t("需价格例外审核"):t(quoteReason(r.status))}</strong>}</p>)}</div>}
    {o.priceSnapshots?.length>0&&<details><summary>{t("价格锁定记录")}</summary>{o.priceSnapshots.map((r:Row)=><p key={r.id}><SkuLabel sku={r.sku}/> · {t(r.phase==="approval"?"审批":"申请")} · v{r.price_version} · {money(r.unit_price)} · {r.reason}</p>)}</details>}
    {(o.revisions||[]).map((r:Row)=><details className="wh-action-box" key={r.replacementOrderId}><summary>{t("商品调整记录")} · {r.originalOrderNo} → {r.replacementOrderNo}</summary><p>{r.actorName} · {r.createdAt} · {r.reason}</p><p>{t("调整前 / 调整后金额")}：{money(r.beforeAmount)} / {money(r.afterAmount)}</p>{r.changes.filter((i:Row)=>i.beforeQty!==i.afterQty).map((i:Row)=><p key={i.itemId}><SkuLabel sku={i.sku}/> · {i.beforeQty} → {i.afterQty} {t("件")}</p>)}</details>)}
    <OrderActionFeedback feedback={feedback}/>
    {o.workflow&&<WholesaleWorkflow order={o} data={data} busy={busy} mutate={mutate} refresh={refresh} notice={notice}/>}
    {o.workflow&&o.capabilities?.ship&&<ShipmentForm order={o} data={data} busy={busy} mutate={mutate} refresh={refresh} notice={notice}/>}
    {!o.workflow&&actor.role==="管理员"&&o.status==="pending"&&<div className="wh-action-box"><h5>{t("缺货或填错商品？")}</h5><p className="wh-copy">{t("管理员可减少数量或移除商品，原单保留，新单重新审批；不会直接扣减库存。")}</p>{o.entries.length||(o.financeFiles||[]).length?<p className="wh-warning">{t("本单已有财务记录或凭据，请先由财务核对。")}</p>:showRevision?<PendingOrderRevision order={o} data={data} busy={busy} mutate={mutate} close={()=>setShowRevision(false)}/>:<button className="btn" disabled={busy} onClick={()=>setShowRevision(true)}>{t("修改待审批商品")}</button>}</div>}

    {(!o.workflow&&can("wholesale.approve")&&(o.status==="pending"||active))&&<div className="wh-action-box"><h5>{o.status==="pending"?t("财务审核（管理员可协助）"):t("调整供应链负责人")}</h5>{ownApproval&&o.status==="pending"&&<p className="wh-warning">{t("本单申请人或销售负责人不能自行审批，请财务或另一位管理员处理。")}</p>}<div className="wh-grid">{o.sale_type==="legacy"&&o.status==="pending"&&<Field label={t("补充历史订单业务类型")}><select required value={legacyType} onChange={e=>setLegacyType(e.target.value)}><option value="">{t("请选择业务类型")}</option>{Object.entries(SALE_TYPES).map(([value,label])=><option key={value} value={value}>{t(label)}</option>)}</select></Field>}<Field label={t("供应链负责人")}><select value={supply} onChange={e=>setSupply(e.target.value)}><option value="">{t("请选择")}</option>{data.users.filter((u:Row)=>u.role==="供应链").map((u:Row)=><option key={u.id} value={u.id}>{u.name}</option>)}</select></Field><Field label={t("审批 / 调整原因")}><input value={reason} onChange={e=>setReason(e.target.value)} placeholder={t("寄售、清仓、驳回、改派或取消时必填")}/></Field></div>{o.status==="pending"&&<label className="wh-check"><input type="checkbox" checked={stockConfirmed} onChange={e=>setStockConfirmed(e.target.checked)}/>{t("已核对 TikTok、Shopee 为可分别扣减的独立库存份额，没有重复计算同一批实物")}</label>}{o.status==="pending"&&priceException&&<label className="wh-check wh-warning"><input type="checkbox" checked={priceExceptionConfirmed} onChange={e=>setPriceExceptionConfirmed(e.target.checked)}/>{t("已核实未报价、过期或低价原因，同意本单价格例外")}</label>}<div className="wh-actions">{o.status==="pending"?<><button className="btn primary" disabled={busy||ownApproval||missingQuote||(priceException&&(!priceExceptionConfirmed||reason.trim().length<4))||!supply||!stockConfirmed||(o.sale_type==="legacy"&&!legacyType)||((o.payment_terms==="credit"||["consignment","clearance_cash"].includes(legacyType||o.sale_type))&&reason.trim().length<4)} onClick={()=>mutate("orderApprove",{...base,supplyUserId:supply,stockBasisConfirmed:stockConfirmed,priceExceptionConfirmed,priceVersions:Object.fromEntries((o.pricingReview||[]).map((r:Row)=>[r.sku,r.version])),reason,...(o.sale_type==="legacy"?{saleType:legacyType}:{})})}>{busy?t("正在处理…"):t("批准并锁库存")}</button><button className="btn danger" disabled={busy||ownApproval||reason.length<4} onClick={()=>mutate("orderReject",{...base,reason})}>{t("驳回")}</button></>:<button className="btn" disabled={busy||!supply||reason.length<4} onClick={()=>mutate("orderReassign",{...base,supplyUserId:supply,reason})}>{t("保存改派")}</button>}{o.status==="partial"&&<button className="btn danger" disabled={busy||reason.length<4} onClick={()=>mutate("orderCloseRemainder",{...base,reason})}>{t("取消未发余量并结单")}</button>}{(o.status==="pending"||actor.role==="管理员")&&!o.items.some((i:Row)=>i.shipped_qty>0)&&<button className="btn danger" disabled={busy||reason.length<4} onClick={()=>mutate("orderCancel",{...base,reason})}>{t("取消订单并释放预留")}</button>}</div>{!supply&&<p className="wh-copy">{t("请先由管理员在账号权限中配置已登录成员的供应链岗位。")}</p>}</div>}
    {o.status==="pending"&&can("wholesale.finance")&&<div className="wh-action-box"><h5>{t("审核附件（回款凭证）")}</h5><FinanceProofPicker order={o} busy={busy} refresh={refresh}/></div>}
    {!o.workflow&&o.status==="pending"&&actor.role!=="管理员"&&can("wholesale.create")&&<div className="wh-actions"><input aria-label={t("撤回申请原因")} value={reason} onChange={e=>setReason(e.target.value)} placeholder={t("填写撤回申请原因")}/><button className="btn danger" disabled={busy||reason.length<4} onClick={()=>mutate("orderCancel",{...base,reason})}>{t("撤回申请")}</button></div>}
    {!o.workflow&&active&&can("wholesale.ship")&&<><div className="wh-actions">{o.status==="approved"&&<button className="btn" disabled={busy} onClick={()=>mutate("orderPack",base)}>{t("供应链已接单，安排打包")}</button>}</div><ShipmentForm order={o} data={data} busy={busy} mutate={mutate} refresh={refresh} notice={notice}/></>}
    <div className="wh-actions">{can("wholesale.finance")&&<button className="btn" onClick={()=>setShowFinance(!showFinance)}>{o.refundDue>0?t("确认退款"):invoiceExcess>0?t("登记开票冲销"):t("回款 / 开票登记")}</button>}{can("wholesale.return")&&(!o.workflow||actor.role==="管理员"||actor.id===(o.warehouse_user_id||o.workflow.warehouseUserId))&&o.items.some((i:Row)=>i.shipped_qty>i.returned_qty)&&<button className="btn" onClick={()=>setShowReturn(!showReturn)}>{t("登记退货")}</button>}</div>
    {showFinance&&<><FinanceForm order={o} busy={busy} mutate={mutate} refresh={refresh}/><FinanceCorrection order={o} busy={busy} mutate={mutate}/></>} {showReturn&&<ReturnForm order={o} busy={busy} mutate={mutate}/>}
    {o.sale_type==="consignment"&&<ConsignmentPanel order={o} busy={busy} mutate={mutate} editable={can("wholesale.finance")}/>}
    {o.shipments.length>0&&<CustomerReceipts order={o} actor={actor} busy={busy} mutate={mutate}/>}
    <h5>{t("发货记录")}</h5>{!o.shipments.length?<Empty>{t("尚未发货。")}</Empty>:o.shipments.map((s:Row)=><div className="wh-history" key={s.id}><strong>{s.shipment_no} · {s.business_date}</strong><p>{s.transfer?<strong className="wh-direct-label">{t("仓外退货直转")}</strong>:s.warehouse} → {s.carrier} {t("单号：")}{s.tracking_no||t("凭照片 / 视频出库")}</p>
      {(s.erp_warehouse||s.erp_bill_number)&&<p>{t("千易")} · {[s.erp_warehouse,s.erp_bill_number].filter(Boolean).join(' · ')}</p>}
      <p>{s.items.map((i:Row)=>`${o.items.find((r:Row)=>r.id===i.order_item_id)?.sku} × ${i.qty}`).join("；")}</p><div className="wh-actions">{s.proofs.map((f:Row)=><a key={f.id} href={workspaceResourceUrl(`/api/wholesale/files?id=${encodeURIComponent(f.id)}&lang=${language}`)} target="_blank" rel="noreferrer">{t("查看")}{f.name}</a>)}</div></div>)}
    <h5>{t("结算与退货记录")}</h5><div className="table-wrap"><table><thead><tr><th>{t("日期")}</th><th>{t("类型")}</th><th>{t("金额 IDR")}</th><th>{t("凭证")}</th><th>{t("说明")}</th></tr></thead><tbody>{o.entries.map((r:Row)=><tr key={r.id}><td>{r.business_date}</td><td>{t(financeLabels[r.kind]||({receipt_void:"回款冲正",refund_void:"退款冲正",receipt_unallocate:"撤销收款核销"} as Row)[r.kind]||r.kind)}</td><td>{money(r.amount)}</td><td>{r.reference}{can("wholesale.finance")&&<button className="btn" onClick={()=>setProofEntryId(r.id)}>{t("回款凭证 / 财务附件")} · {(o.financeFiles||[]).filter((f:Row)=>f.finance_entry_id===r.id).length}</button>}</td><td>{r.note}</td></tr>)}{o.returns.map((r:Row)=><tr key={r.id}><td>{r.business_date}</td><td>{t("退货")}{r.qty} {t("件 ·")}{r.offsite?<strong className="wh-direct-label">{t("仓外退货")}</strong>:r.warehouse_receipt_id?t("实收后财务核定"):r.resellable?t("可售"):t("隔离")}</td><td>{money(r.amount)}</td><td>{r.proof_ref}{!r.warehouse_receipt_id&&<small>{t("凭证行号")} {r.proof_line??1}</small>}
      {duplicateReturns.has(r)&&<strong style={{display:"block",color:"var(--amber, #8a5508)"}}>{t("疑似重复，请核对原件")}</strong>}
    </td><td>{r.reason}
      {r.offsite&&<OffsiteReceipt key={o.version+"-"+r.offsite.received} info={r.offsite} orderId={o.id} version={o.version} returnId={r.id} date={r.business_date} today={today()} busy={busy} mutate={mutate}/>}
    </td></tr>)}</tbody></table></div>{!o.entries.length&&!o.returns.length&&<Empty>{t("尚无回款、开票或退货记录。")}</Empty>}
    {can("wholesale.finance")&&proofEntry&&<div className="wh-action-box wh-finance-proof-panel" ref={proofTarget}><div className="panel-head"><h5>{t("回款凭证 / 财务附件")} · {proofEntry.reference}</h5><button className="btn" onClick={()=>setProofEntryId("")}>{t("收起")}</button></div><p>{proofEntry.business_date} · {t(financeLabels[proofEntry.kind]||proofEntry.kind)} · {money(proofEntry.amount)}</p><FinanceProofPicker key={proofEntry.id} order={o} busy={busy} refresh={refresh} entryId={proofEntry.id}/></div>}
  </Panel>;
}

type ShipmentProps={order:Row;data:Row;busy:boolean;mutate:Mutate;refresh:()=>Promise<void>;notice:(s:string)=>void};
function ShipmentForm(props:ShipmentProps){
  const {order:o,busy}=props,{t}=useWholesaleLanguage();
  const [direct,setDirect]=useState(false);
  const {rows,hasDirect,hasWarehouse}=splitRemaining(o.items,o.transfers);
  const transfer=hasDirect&&(direct||!hasWarehouse);
  const batch=rows.map(r=>({...r,remaining:transfer?r.direct:r.warehouse})).filter(r=>r.remaining>0);
  return <>
    {hasDirect&&hasWarehouse&&<div className="wh-dispatch-split" role="group" aria-label={t("本批发货来源")}>
      <button type="button" className="btn" aria-pressed={!transfer} disabled={busy} onClick={()=>setDirect(false)}>{t("仓库发货")}</button>
      <button type="button" className="btn" aria-pressed={transfer} disabled={busy} onClick={()=>setDirect(true)}>{t("仓外退货直转")}</button>
      <small>{t("两种来源分批交接，各自登记凭证。")}</small>
    </div>}
    <ShipmentBatch key={transfer?"direct":"warehouse"} {...props} batch={batch} transfer={transfer}/>
  </>;
}

function ShipmentBatch({order:o,data,busy,mutate,refresh,notice,batch,transfer}:ShipmentProps&{batch:Row[];transfer:boolean}){
  const {t,language,money}=useWholesaleLanguage();
  const minimumShipDate=[o.business_date,...(o.workflow?[o.workflow.customerConfirmedAt,o.workflow.releaseInstruction?.issuedAt].filter(Boolean).map((value:string)=>new Date(new Date(value).getTime()+7*3600000).toISOString().slice(0,10)):[])].filter(Boolean).sort().at(-1);
  const [form,setForm]=useState({businessDate:today(),trackingNo:"",erpBillNumber:"",erpWarehouse:"",carrier:"",warehouse:o.workflow?.warehouse||"",note:"",handoverConfirmed:false}),[quantities,setQuantities]=useState<Record<string,string>>(Object.fromEntries(batch.map(i=>[i.id,String(i.remaining)]))),[proofIds,setProofIds]=useState<string[]>(o.files.map((f:Row)=>f.id)),[file,setFile]=useState<File|null>(null),[uploading,setUploading]=useState(false);
  const upload=async()=>{if(!file)return;setUploading(true);try{const form=new FormData();form.append("orderId",o.id);form.append("file",file);const r=await responseJson(await fetch(`/api/wholesale/files?lang=${language}`,{method:"POST",body:form}));setProofIds([...proofIds,r.id]);setFile(null);await refresh();notice("凭证已上传，请核对实际出库数量后确认发货。");}catch(e){notice(e instanceof Error?e.message:"凭证上传失败");}finally{setUploading(false);}};
  return <form className="wh-action-box" onSubmit={async e=>{e.preventDefault();await mutate("orderShip",{orderId:o.id,version:o.version,businessDate:form.businessDate,carrier:form.carrier,trackingNo:form.trackingNo,note:form.note,handoverConfirmed:form.handoverConfirmed,
    ...(transfer?{transfer:true}:{warehouse:form.warehouse,erpBillNumber:form.erpBillNumber,...shipmentWarehouse(data.outboundDirectory,form.warehouse,form.erpWarehouse)}),
    proofIds,items:batch.filter((i:Row)=>Number(quantities[i.id])>0).map((i:Row)=>({itemId:i.id,qty:Number(quantities[i.id])}))});}}><h5>{t(transfer?"仓外退货直转":"仓库实际发货登记")}</h5><p className="wh-copy">{t(o.workflow?"可分批发货；未发的 SKU 填 0。须有打包照片和物流单号；Lalamove 也须填写订单号。":"可分批发货；未发的 SKU 填 0。物流单号与出库照片／视频至少提供一种。上传凭证本身不会改变发货状态。")}</p>{o.payment_terms==="prepaid"&&o.outstanding>0&&<p className="wh-warning">{t("先款后货订单仍待收")}{money(o.outstanding)}{t("；财务确认前无法提交发货。")}</p>}{!transfer&&<TableImport kind="shipment" busy={busy||uploading} maxRows={batch.length} contextKey={`${o.id}:${o.version}`} templateRows={batch.map((i:Row)=>({itemId:i.id,sku:i.sku,qty:""}))} description="导入当前订单的实际发货数量；未出现在文件中的SKU不会发货。核对仓库、物流及实际交付后再确认扣库。" onApply={rows=>{const matched=matchImportItems(rows,batch);setQuantities(Object.fromEntries(matched.map((r:Row)=>[r.itemId,String(r.qty)])));return true;}}/>}<div className="wh-grid">{batch.map((i:Row)=><Field key={i.id} label={t("{0} · 剩余 {1} 件",[i.sku,i.remaining])}><input type="number" min="0" max={i.remaining} step="1" value={quantities[i.id]??""} onChange={e=>setQuantities({...quantities,[i.id]:e.target.value})}/></Field>)}{!transfer&&<Field label={t("实际发货仓库")}><DispatchWarehouseInput directory={data.outboundDirectory} value={form.warehouse} readOnly={!!o.workflow}
     onChange={warehouse=>setForm({...form,warehouse,erpWarehouse:data.outboundDirectory?.enabled?"":form.erpWarehouse})}/></Field>}
    <Suspense fallback={null}><BiteshipFill orderId={o.id} transfer={!!transfer} onUse={(carrier,trackingNo,counts)=>{setForm({...form,carrier,trackingNo});setQuantities(counts)}}/></Suspense>
    <DocumentReader kind="shipping" busy={busy} onApply={v=>{
      if(!v.carrier&&!v.trackingNo)throw Error(t("请核对物流公司和运单号"));
      setForm({...form,carrier:v.carrier||form.carrier,trackingNo:v.trackingNo||form.trackingNo});
    }}/>
    {[["carrier","承运商 / 自提方式"],["trackingNo",o.workflow?"物流单号 / Lalamove 订单号":"物流单号（与出库影像二选一）"]].map(([key,label])=><Field key={key} label={label}><input required={!!o.workflow||key!=="trackingNo"} value={String(form[key as keyof typeof form])} onChange={e=>setForm({...form,[key]:e.target.value})}/></Field>)}
    {!transfer&&<OutboundFields directory={data.outboundDirectory} localName={form.warehouse} warehouse={form.erpWarehouse} bill={form.erpBillNumber} disabled={busy||uploading} onChange={(key,value)=>setForm({...form,[key]:value})}/>}
    <Field label={t(transfer?"实际交接日期":"实际出库日期")}><input required type="date" max={today()} min={minimumShipDate} value={form.businessDate} onChange={e=>setForm({...form,businessDate:e.target.value})}/></Field></div>{!o.workflow&&<><div className="wh-upload"><Field label={t("出库照片或视频 · 每份不超过20MB")}><span className="wh-file-control"><span>{t("选择照片或视频")}</span><span className="wh-file-name">{file?.name||t("未选择文件")}</span><input type="file" aria-label={t("选择照片或视频")} accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime" onChange={e=>setFile(e.target.files?.[0]||null)}/></span></Field><button type="button" className="btn" disabled={!file||uploading||busy} onClick={upload}>{uploading?t("上传中…"):t("上传凭证")}</button></div><div>{o.files.map((f:Row)=><label className="wh-check" key={f.id}><input type="checkbox" checked={proofIds.includes(f.id)} onChange={e=>setProofIds(e.target.checked?[...proofIds,f.id]:proofIds.filter(id=>id!==f.id))}/>{f.name}</label>)}</div></>}{o.workflow&&<div><p>{t("本批发货沿用已确认的打包照片，不能重复使用之前批次的凭据。")}</p>{(o.workflow.packProofs||[]).map((f:Row)=><a className="btn" key={f.id} href={workspaceResourceUrl(`/api/wholesale/files?id=${encodeURIComponent(f.id)}&lang=${language}`)} target="_blank" rel="noreferrer">{t("查看")}{f.name}</a>)}</div>}<label className="wh-check"><input type="checkbox" checked={form.handoverConfirmed} onChange={e=>setForm({...form,handoverConfirmed:e.target.checked})}/>{t(transfer?"已与保管人核实，本批退货已实际交付承运人或客户":"已与仓库核实，货物已实际交付承运人或客户，数量与本次登记一致")}</label><button className="btn primary" disabled={busy||uploading||!batch.some(i=>Number(quantities[i.id])>0)||!form.handoverConfirmed||(o.payment_terms==="prepaid"&&o.outstanding>0)}>{t(transfer?"确认直转交接":"确认本次发货并扣库存")}</button></form>;
}

function ConsignmentPanel({order:o,busy,mutate,editable}:{order:Row;busy:boolean;mutate:Mutate;editable:boolean}){
  const {t,money}=useWholesaleLanguage();
  const [form,setForm]=useState({itemId:"",kind:"sale",qty:"",businessDate:today(),reference:"",note:""});
  const sales=o.consignmentSales||[];
  return <section className="wh-action-box"><h5>{t("寄售已售结算")}</h5><p className="wh-copy">{t("财务根据客户销售对账单确认实际已售数量，生成应结算金额，再登记回款。确认已售不再次扣库存；冲正保留记录。")}</p>
    <div className="table-wrap"><table><thead><tr><th>SKU</th><th>{t("客户处未售数量")}</th><th>{t("已确认净售数量")}</th><th>{t("已售金额IDR")}</th></tr></thead><tbody>{o.items.map((i:Row)=>{const sold=consignmentSold(sales,o.returns,i.id);return <tr key={i.id}><td><SkuLabel sku={i.sku}/></td><td>{i.shipped_qty-i.returned_qty-sold}</td><td>{sold}</td><td>{money(sold*i.unit_price)}</td></tr>;})}</tbody></table></div>
    {editable&&["partial","completed","closed"].includes(o.status)&&<form onSubmit={async e=>{e.preventDefault();await mutate("consignmentSettle",{orderId:o.id,version:o.version,...form});}}><div className="wh-grid">
      <Field label="SKU"><select required value={form.itemId} onChange={e=>setForm({...form,itemId:e.target.value})}><option value="">{t("选择 SKU")}</option>{o.items.filter((i:Row)=>i.shipped_qty>0).map((i:Row)=><option key={i.id} value={i.id}>{i.sku}</option>)}</select></Field>
      <Field label="类型"><select value={form.kind} onChange={e=>setForm({...form,kind:e.target.value})}><option value="sale">{t("确认客户已售")}</option><option value="correction">{t("冲正错误已售")}</option></select></Field>
      <Field label="本次已售数量"><input required type="number" min="1" step="1" value={form.qty} onChange={e=>setForm({...form,qty:e.target.value})}/></Field>
      <Field label="业务日期"><input required type="date" max={today()} value={form.businessDate} onChange={e=>setForm({...form,businessDate:e.target.value})}/></Field>
      <Field label="核对凭证"><input required maxLength={160} value={form.reference} onChange={e=>setForm({...form,reference:e.target.value})}/></Field>
      <Field label="核对说明"><input required minLength={4} maxLength={600} value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></Field>
    </div><button className="btn primary" disabled={busy}>{t("保存寄售结算")}</button></form>}
    <details><summary>{t("寄售结算记录")}</summary>{sales.map((r:Row)=><p key={r.id}>{r.business_date} · {o.items.find((i:Row)=>i.id===r.order_item_id)?.sku} · {r.qty} · {money(r.amount)} · {r.reference} · {r.actor_name} · {r.note}</p>)}</details>
  </section>;
}

function FinanceProofPicker({order:o,busy,refresh,entryId,selected,onSelect,onUploading}:{order:Row;busy:boolean;refresh:()=>Promise<void>;entryId?:string;selected?:string[];onSelect?:(ids:string[])=>void;onUploading?:(uploading:boolean)=>void}){
  const {t,language,stamp}=useWholesaleLanguage();
  const [file,setFile]=useState<File|null>(null),[uploading,setUploading]=useState(false),[message,setMessage]=useState(""),[failed,setFailed]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  const files=(o.financeFiles||[]).filter((f:Row)=>entryId?f.finance_entry_id===entryId:!f.finance_entry_id);
  const upload=async()=>{
    if(!file||uploading)return;setUploading(true);onUploading?.(true);setMessage("");setFailed(false);
    try{
      const body=new FormData();body.append("orderId",o.id);body.append("purpose","finance");body.append("file",file);if(entryId)body.append("entryId",entryId);
      const result=await responseJson(await fetch(`/api/wholesale/files?lang=${language}`,{method:"POST",body}));
      if(onSelect)onSelect([...new Set([...(selected||[]),result.id])]);
      setFile(null);if(input.current)input.current.value="";
      setMessage(entryId?"凭证已补充到本条财务记录。":onSelect?"凭证已上传，请勾选后随财务记录一起保存。":"审核凭证已保存到本订单；登记回款时可关联财务记录。");
      try{await refresh();}catch{setMessage("凭证已上传，列表刷新失败，请刷新页面查看，无需重复上传。");}
    }catch(error){setFailed(true);setMessage(error instanceof Error?error.message:"凭证上传失败");}
    finally{setUploading(false);onUploading?.(false);}
  };
  return <div className="wh-finance-proofs"><p className="wh-copy">{t("支持图片或PDF，每份不超过20MB，每条财务记录最多10份。仅财务和管理员可查看；上传不代表已到账。")}</p>
    <div className="wh-upload"><Field label={t("选择回款凭证（图片 / PDF）")}><span className="wh-file-control"><span>{t("选择文件")}</span><span className="wh-file-name">{file?.name||t("未选择文件")}</span><input ref={input} type="file" aria-label={t("选择回款凭证（图片 / PDF）")} accept="image/jpeg,image/png,image/webp,application/pdf" disabled={busy||uploading} onChange={e=>setFile(e.target.files?.[0]||null)}/></span></Field><button type="button" className="btn" disabled={busy||uploading||!file||(entryId?files.length>=10:(selected||[]).length>=10)} onClick={upload}>{uploading?t("上传中…"):t("上传回款凭证")}</button></div>
    {message&&<p role={failed?"alert":"status"} className={failed?"wh-warning":"wh-copy"}>{t(message)}</p>}
    {files.map((f:Row)=><div className="wh-history" key={f.id}>{onSelect&&<label className="wh-check"><input type="checkbox" disabled={busy||uploading||(!selected?.includes(f.id)&&(selected||[]).length>=10)} checked={selected?.includes(f.id)||false} onChange={e=>onSelect(e.target.checked?[...(selected||[]),f.id]:(selected||[]).filter(id=>id!==f.id))}/>{t("关联本次财务记录")}</label>}<a href={workspaceResourceUrl(`/api/wholesale/files?id=${encodeURIComponent(f.id)}&lang=${language}`)} target="_blank" rel="noreferrer">{t("查看")}{f.name}</a><small>{t("上传人：")}{f.actor_name||"—"} · {stamp(f.created_at)}</small></div>)}
  </div>;
}
function excessInvoice(order:Row){
  return order.invoiced>order.payable?order.invoiced-order.payable:0;
}

function FinanceForm({order:o,busy,mutate,refresh}:{order:Row;busy:boolean;mutate:Mutate;refresh:()=>Promise<void>}){
  const {t}=useWholesaleLanguage();
  // Only suggest the excess after a partial return. Finance still confirms
  // the actual amount, document and business date before anything is posted.
  const invoiceExcess=excessInvoice(o);
  const amounts:Record<string,number>={receipt:o.outstanding,refund:o.refundDue,invoice:o.invoiceRemaining,invoice_void:invoiceExcess||o.invoiced};
  const initialKind=o.refundDue>0?"refund":invoiceExcess>0?"invoice_void":"receipt";
  const [form,setForm]=useState({kind:initialKind,amount:String(amounts[initialKind]||""),reference:"",businessDate:today(),note:""});
  const [proofIds,setProofIds]=useState<string[]>([]),[uploading,setUploading]=useState(false);
  return <form className="wh-action-box" onSubmit={async e=>{e.preventDefault();if(uploading)return;if(await mutate("financeAdd",{orderId:o.id,version:o.version,...form,proofIds})){setProofIds([]);setForm({...form,amount:"",reference:"",note:""});}}}><h5>{t("财务核销")}</h5><p className="wh-copy">{t("核对销售公司对公账户实际到账后再确认回款。上传转账截图或订单发货不代表到账。金额和票据按实际记录，原记录不能直接删除。")}</p><section className="wh-finance-upload-entry" aria-label={t("回款凭证 / 财务附件")}>{/* Keep evidence visible before accounting fields. */}<h5>{t("回款凭证 / 财务附件")}</h5><FinanceProofPicker order={o} busy={busy} refresh={refresh} selected={proofIds} onSelect={setProofIds} onUploading={setUploading}/></section><div className="wh-grid"><Field label={t("登记类型")}><select value={form.kind} onChange={e=>{const kind=e.target.value;setForm({...form,kind,amount:String(amounts[kind]||"")});}}>{Object.entries(financeLabels).map(([k,v])=><option key={k} value={k}>{t(v)}</option>)}</select></Field><Field label={t("金额 IDR")}><input required type="number" min="1" step="1" value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})}/></Field><Field label={t("唯一银行流水号 / 票据编号")}><input required value={form.reference} onChange={e=>setForm({...form,reference:e.target.value})}/></Field><Field label={t("实际业务日期")}><input required type="date" max={today()} min={o.business_date} value={form.businessDate} onChange={e=>setForm({...form,businessDate:e.target.value})}/></Field><Field label={t("核对说明及账户 / 票据依据")} wide><textarea required minLength={4} value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></Field></div>

    <p className="wh-copy">{t("附件可先上传，核对到账后再确认财务记录；历史记录可在下方补充凭证。")}</p><button className="btn primary" disabled={busy||uploading}>{t("确认财务记录")}</button></form>;
}

function ReturnForm({order:o,busy,mutate}:{order:Row;busy:boolean;mutate:Mutate}){
  const {t}=useWholesaleLanguage();
  const [form,setForm]=useState({itemId:"",qty:"1",businessDate:today(),reason:"",proofRef:"",proofLine:"1",receivedConfirmed:false,resellable:false,consignmentSoldQty:""});
  const [offsite,setOffsite]=useState(false),[location,setLocation]=useState(""),[custodian,setCustodian]=useState(""),[checked,setChecked]=useState(false);
  const item=o.items.find((i:Row)=>i.id===form.itemId);
  const checkProof=({itemId,proofRef,proofLine,qty}:Row)=>!returnProofLine(proofLine)?invalidProofLine:
    proofRef&&!returnProofKey(proofRef)?invalidProofRef:returnProofConflict(o.returns||[],{itemId,proofRef,proofLine,qty});
  const conflict=checkProof(form);
  const ready=!conflict&&(offsite?checked&&!!location.trim()&&!!custodian.trim():form.receivedConfirmed);
  const matchReturn=(rows:Row[])=>{
    const [row]=matchImportItems(rows,o.items.map((i:Row)=>({...i,remaining:i.shipped_qty-i.returned_qty})));
    const message=checkProof(row);
    if(message)throw Error(message);
    return row;
  };
  return <form className="wh-action-box" onSubmit={async e=>{
    e.preventDefault();if(!ready||busy)return;
    await mutate("orderReturn",{orderId:o.id,version:o.version,...form,proofLine:returnProofLine(form.proofLine),
      ...(offsite?{offsite:true,location:location.trim(),custodian:custodian.trim(),checked,resellable:true,receivedConfirmed:false}:{})});
  }}>
    <h5>{t("登记退货")}</h5>
    <div className="wh-dispatch-split" role="group" aria-label={t("退货去向")}>
      {[false,true].map(direct=><button key={String(direct)} type="button" className="btn" disabled={busy} aria-pressed={offsite===direct} onClick={()=>{
        if(offsite===direct)return;
        setOffsite(direct);setChecked(false);setForm({...form,receivedConfirmed:false,resellable:false});
      }}>{t(direct?"仓外退货 · 待直转":"仓库实收")}</button>)}
    </div>
    {offsite&&<div className="wh-grid">
      <Field label={t("存放点")}><input required maxLength={160} value={location} onChange={e=>setLocation(e.target.value)}/></Field>
      <Field label={t("保管人")}><input required maxLength={100} value={custodian} onChange={e=>setCustodian(e.target.value)}/></Field>
    </div>}
    <DocumentReader kind="returns" busy={busy} onApply={v=>{
      if(v.customer&&![o.customer?.name,o.customer?.company_short_name,o.customer?.code].includes(v.customer))throw Error(t("客户与原单不符，请先核对"));
      if(!v.sku||!v.qty||!v.proofRef)throw Error(t("请核对 SKU、数量和凭证编号"));
      const r=matchReturn([{_row:1,sku:v.sku,qty:Number(v.qty),proofRef:v.proofRef,proofLine:v.proofLine||"1"}]);
      setChecked(false);setForm({...form,itemId:r.itemId,qty:v.qty,businessDate:v.businessDate||form.businessDate,
        proofRef:v.proofRef,proofLine:String(r.proofLine),reason:v.reason||"",receivedConfirmed:false,resellable:false,consignmentSoldQty:""});
    }}/>
    <TableImport kind="returns" busy={busy} contextKey={`${o.id}:${o.version}:${offsite}`}
      description="每次导入一条退货明细。凭证行号默认 1，同一明细分批退货时按原凭证填写不同行号。"
      validate={matchReturn} onApply={rows=>{
        const row=matchReturn(rows);
        setChecked(false);
        setForm({...form,itemId:row.itemId,qty:String(row.qty),businessDate:row.businessDate,proofRef:row.proofRef,
          proofLine:String(row.proofLine||1),reason:row.reason,receivedConfirmed:false,resellable:false,consignmentSoldQty:""});
        return true;
      }}/>
    <div className="wh-grid"><Field label={t("原订单 SKU")}><select required value={form.itemId} onChange={e=>setForm({...form,itemId:e.target.value})}><option value="">{t("选择 SKU")}</option>{o.items.filter((i:Row)=>i.shipped_qty>i.returned_qty).map((i:Row)=><option key={i.id} value={i.id}>{i.sku} {t("· 最多")}{i.shipped_qty-i.returned_qty} {t("件")}</option>)}</select></Field><Field label={t("实际收回件数")}><input required type="number" min="1" step="1" max={item?item.shipped_qty-item.returned_qty:undefined} value={form.qty} onChange={e=>setForm({...form,qty:e.target.value})}/></Field><Field label={t("收回日期")}><input required type="date" max={today()} min={o.business_date} value={form.businessDate} onChange={e=>setForm({...form,businessDate:e.target.value})}/></Field><Field label={t("验收单号 / 凭证引用")}><input required maxLength={240} value={form.proofRef} onChange={e=>setForm({...form,proofRef:e.target.value})}/></Field>
      <Field label={t("凭证行号（默认 1）")}><input type="number" min="1" max="1000000000" step="1" placeholder="1" value={form.proofLine} onChange={e=>setForm({...form,proofLine:e.target.value})}/></Field>
      <Field label={t("退货原因")} wide><input required minLength={4} value={form.reason} onChange={e=>setForm({...form,reason:e.target.value})}/></Field></div>{o.sale_type==="consignment"&&<Field label={t("本次退货中已确认售出数量")}><input required type="number" min="0" step="1" value={form.consignmentSoldQty} onChange={e=>setForm({...form,consignmentSoldQty:e.target.value})}/></Field>}
    {conflict&&<p className="notice warn" role="alert">{t(conflict)}</p>}
    {offsite?<><label className="wh-check"><input required type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/>{t("已在仓外收回并验收合格，确认可转给其他客户")}</label>
      <p className="wh-copy">{t("登记后按原单计算退货，货品由保管人暂存，不计入仓库库存。退款由财务另行办理。")}</p>
    </>:<><label className="wh-check"><input type="checkbox" checked={form.receivedConfirmed} onChange={e=>setForm({...form,receivedConfirmed:e.target.checked})}/>{t("仓库已经实际收回以上货品")}</label><label className="wh-check"><input type="checkbox" checked={form.resellable} onChange={e=>setForm({...form,resellable:e.target.checked})}/>{t("已验收合格，可直接恢复可售库存；未勾选则进入隔离库存")}</label><p className="wh-copy">{t("按原扣库渠道归还库存。寄售退货须区分已确认售出与未售部分，仅已确认售出部分冲减销售；实际退款由财务另行登记。")}</p></>}
    <button className="btn primary" disabled={busy||!ready}>{t(offsite?"确认仓外退货":"确认退货入库")}</button>
  </form>;
}

function FinanceReconciliation({report:r,exporting,download}:{report:Row;exporting:boolean;download:()=>void}){
  const {t,money}=useWholesaleLanguage();
  const totals=r.totals;
  return <><Panel title={t("{0} 财务月度对账",[r.month])} action={<button className="btn primary" disabled={exporting} onClick={download}>{exporting?t("生成中…"):t("导出本月对账Excel")}</button>}>
    <p className="wh-copy">{t("统计截至")}{r.cutoff}{t("，共")}{r.orderCount} {t("笔订单。")}{r.isClosedMonth?t("历史月份按期末业务日期重新计算，之后收到的款项归入之后月份。"):t("本月为截至今日的累计对账，月末可再次导出。")}</p>
    <div className="wh-metrics">{[["期初待收",totals.openingReceivable],["期初预收或待退",totals.openingAdvance],["本月确认销售额",totals.salesAmount],["本月退货金额",totals.returnAmount],["本月回款",totals.receipts],["本月退款",totals.refunds],["期末待收",totals.closingReceivable],["期末预收或待退",totals.closingAdvance],["本月净销售额",totals.netSales]].map(([label,value])=><article key={String(label)}><span>{t(label)}</span><strong>{money(value)}</strong></article>)}</div>
    <p className="wh-copy">{t("期末余额 = 期初余额 + 确认销售额 − 退货金额 − 回款 + 退款。余额为正表示已出库待收，为负表示预收或待退款。各订单余额分别列示，避免不同客户互相抵消。")}</p>
    <div className="table-wrap"><table><thead><tr><th>{t("订单 / 客户")}</th><th>{t("销售")}</th><th>{t("期初余额")}</th><th>{t("本月确认销售额")}</th><th>{t("退货金额")}</th><th>{t("回款 / 退款")}</th><th>{t("结算金额净回款")}</th><th>{t("期末余额")}</th><th>{t("期末结算状态")}</th></tr></thead><tbody>{r.rows.map((o:Row)=><tr key={o.id}><td>{o.orderNo}<small>{o.customerName}</small></td><td>{o.salesName}</td><td>{money(o.openingBalance)}</td><td>{money(o.salesAmount)}</td><td>{money(o.returnAmount)}</td><td>{money(o.receipts)}<small>{t("退款")}{money(o.refunds)}</small></td><td>{money(o.netReceipts)}</td><td><strong>{money(o.closingBalance)}</strong></td><td><Badge value={o.settlementStatus}/></td></tr>)}</tbody></table></div>
    {!r.rows.length&&<Empty>{t("截至该月份暂无订单。")}</Empty>}
  </Panel><Panel title={t("Excel对账内容")}><p className="wh-copy">{t("一份文件包含订单总表、订单SKU明细、月度对账、SKU出库明细、收款退款明细、开票明细、退货明细及对账说明与汇总。客户电话和订单编号按文本保存，印尼盾金额按数字保存，方便财务直接筛选、汇总和核对银行流水。")}</p></Panel></>;
}

function Dashboard({dashboard:d}:{dashboard:Row}){
  const {t,fmt,money}=useWholesaleLanguage();
  const max=Math.max(1,...d.customers.map((c:Row)=>Math.abs(c.amount)));
  return <><Panel title={t("{0} 客户销售贡献",[d.month])}><p className="wh-copy">{t("净销售额 = 当月确认销售额 − 当月销售退回额；寄售在确认客户已售时计入。件数按实际出库统计，客户贡献按净销售额计算。")}</p><div className="table-wrap"><table><thead><tr><th>{t("客户")}</th><th>{t("净销售额")}</th><th>{t("贡献占比")}</th><th>{t("净件数")}</th><th>{t("SKU 数")}</th><th>{t("相关订单数")}</th></tr></thead><tbody>{d.customers.map((c:Row)=><tr key={c.id}><td><strong>{c.name}</strong><div className="wh-bar"><span style={{width:`${Math.abs(c.amount)/max*100}%`,background:c.amount<0?"#dc4960":undefined}}/></div></td><td>{money(c.amount)}</td><td>{c.contribution===null?"—":`${(c.contribution*100).toFixed(1)}%`}</td><td>{fmt(c.qty)}</td><td>{c.skuCount}</td><td>{c.orderCount}</td></tr>)}</tbody></table></div>{!d.customers.length&&<Empty>{t("本月尚无发货或退货记录。")}</Empty>}</Panel><div className="wh-dashboard-grid"><Panel title={t("SKU 月度销售")}><div className="table-wrap"><table><thead><tr><th>SKU</th><th>{t("净件数")}</th><th>{t("净销售额")}</th><th>{t("客户数")}</th></tr></thead><tbody>{d.skus.map((s:Row)=><tr key={s.sku}><td><SkuLabel sku={s.sku}/><small>{s.name}</small></td><td>{fmt(s.qty)}</td><td>{money(s.amount)}</td><td>{s.customerCount}</td></tr>)}</tbody></table></div></Panel><Panel title={t("销售人员贡献")}><div className="table-wrap"><table><thead><tr><th>{t("销售")}</th><th>{t("净销售额")}</th><th>{t("客户数")}</th><th>{t("SKU 数")}</th></tr></thead><tbody>{d.salespeople.map((s:Row)=><tr key={s.id}><td>{s.name}</td><td>{money(s.amount)}</td><td>{s.customerCount}</td><td>{s.skuCount}</td></tr>)}</tbody></table></div></Panel></div><Panel title={t("月度统计口径")}><div className="wh-detail"><div><p>{t("发货金额")}{money(d.salesAmount)} {t("退货金额")}{money(d.returnAmount)}</p><p>{t("实际发货")}{fmt(d.quantity)} {t("件 实收退货")}{fmt(d.returnQty)} {t("件")}</p><p>{t("本月发生出库或结算的订单")}{d.orderCount} {t("笔；出库按发货日期，寄售已售按确认日期统计。")}</p></div><div><p>{t("本月对公回款")}{money(d.cashReceived)}</p><p>{t("本月实际退款")}{money(d.cashRefunded)}</p><p>{t("当前合同待收款和待退款按全部有效订单计算，包含未出库约定款项。已出库应收及历史期末余额请查看财务月度对账。")}</p></div></div></Panel></>;
}
