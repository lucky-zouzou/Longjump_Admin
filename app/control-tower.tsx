"use client";
import {DocumentReader} from './document-tools';
import QianyiStockView from './qianyi-stock-view';
import {OperatorWorkspaceProvider,OperatorWorkspaceSelect} from "./operator-workspaces";
import {lazyWorkspace,WorkspaceBoundary,WorkspacePending} from "./workspace-boundary";
const TransportImport=lazyWorkspace(()=>import("./transport-import"));
import {SuccessMark,PendingStatus} from './interaction-feedback';
import ContextHelp from './context-help';
import ForecastEvidence from './forecast-evidence';
import {createElement} from 'react';
import {assistantName,wakeQuestion} from '../lib/employee-wake.mjs';
const EmployeeAssistant=lazyWorkspace(()=>import('./employee-assistant'));
import SkuLabel, {SkuImagesProvider} from './sku-label';

const BestWaybillLookup=lazyWorkspace(()=>import("./best-tracking").then(m=>({default:m.BestWaybillLookup})));
const ProductInformation=lazyWorkspace(()=>import("./product-information"));
const HistoryBrowser=lazyWorkspace(()=>import("./history-browser"));
const Overview=lazyWorkspace(()=>import("./overview"));
import LoginTaskReminder from "./login-task-reminder";
import {forgetTabReminder} from "../lib/login-task-reminder.mjs";
import WorkspaceIcon from "./workspace-icons";
import WorkspaceNavigationScroll from "./workspace-navigation-scroll";
import WorkspaceAreaTabs from "./workspace-area-tabs";
import {workspaceNavigation,resolveWorkspace,searchWorkspaceEntries,mobileWorkspaces,workspaceTaskCounts} from "../lib/workspace-navigation.mjs";
import {WorkspaceGuard,useWorkspaceRoute,useVisibleRefresh} from "./workspace-hooks";
import {workplaceSection} from "../lib/role-workplace.mjs";
import {focusWorkspaceEntity,hasIndependentLedger,workspaceUrl} from "../lib/workspace-model.mjs";
import {createWorkspaceLoader} from "../lib/workspace-loader.mjs";
import {parseWorkspaceResponse} from "../lib/workspace-response.mjs";
const InboundReceipts=lazyWorkspace(()=>import("./inbound-receipts"));
const BusinessReviews=lazyWorkspace(()=>import("./business-reviews"));
const SalesAdSpend=lazyWorkspace(()=>import("./sales-ad-spend"));
const AssignedReconciliation=lazyWorkspace(()=>import("./reconciliation-work"));
const ClosureCenter=lazyWorkspace(()=>import("./closure-center"));
const WarehouseLedger=lazyWorkspace(()=>import("./warehouse-ledger"));
const OperatingFinance=lazyWorkspace(()=>import("./operating-finance"));
const FinanceSalesDashboard=lazyWorkspace(()=>import("./finance-sales-dashboard"));
const SalesDashboard=lazyWorkspace(()=>import("./sales-dashboard"));
const ChannelStockTransfers=lazyWorkspace(()=>import("./channel-stock-transfers"));
const InventoryCountReview=lazyWorkspace(()=>import("./inventory-count-review"));
import type {CountRequest} from "./inventory-count-review";
import {SITE_CURRENCIES,SALES_CURRENCIES} from "../lib/sales-data.mjs";

const TableImport=lazyWorkspace(()=>import("./table-import"));
const MonthlyDemandEditor=lazyWorkspace(()=>import("./monthly-demand-editor"));
const MonthlyApprovals=lazyWorkspace(()=>import("./monthly-approvals"));
const ExecutionFinance=lazyWorkspace(()=>import("./execution-finance"));
const FactoryStock=lazyWorkspace(()=>import("./factory-stock"));
const FactoryDocuments=lazyWorkspace(()=>import("./factory-documents"));
const PurchasePreparation=lazyWorkspace(()=>import("./factory-documents").then(m=>({default:m.PurchasePreparation})));
import './factory-documents.css';
import {useDispatchWorkspace} from './dispatch-workspace';
const SalesImportHistory=lazyWorkspace(()=>import("./sales-import-history"));
import {matchImportItems} from "../lib/tabular-import.mjs";
const ForecastSettings=lazyWorkspace(()=>import("./forecast-settings"));
const SkuCreate=lazyWorkspace(()=>import("./sku-create"));
const ProductionTracking=lazyWorkspace(()=>import("./supply-timeline"));
const ProductionOrders=lazyWorkspace(()=>import("./production-workflow").then(m=>({default:m.ProductionOrders})));
const ReplenishmentExport=lazyWorkspace(()=>import("./replenishment-export"));
const ReplenishmentHistory=lazyWorkspace(()=>import("./replenishment-history"));
const TransportLegCard=lazyWorkspace(()=>import("./transport-workflow"));
const TransportBatchHeader=lazyWorkspace(()=>import("./transport-workflow").then(m=>({default:m.TransportBatchHeader})));
const TransportCreated=lazyWorkspace(()=>import("./transport-workflow").then(m=>({default:m.TransportCreated})));
const PurchaseQuantityChanges=lazyWorkspace(()=>import("./purchase-quantity-changes"));
const PlanChanges=lazyWorkspace(()=>import("./plan-changes"));
const SupplyPicker=lazyWorkspace(()=>import("./plan-changes").then(m=>({default:m.SupplyPicker})));
const PurchaseReassign=lazyWorkspace(()=>import("./plan-changes").then(m=>({default:m.PurchaseReassign})));
const Distribution=lazyWorkspace(()=>import("./distribution"));
const DomesticDistribution=lazyWorkspace(()=>import("./domestic-distribution"));
const MarketingSamples=lazyWorkspace(()=>import("./marketing-samples"));
const Wholesale=lazyWorkspace(()=>import("./wholesale"));
const UserManagement=lazyWorkspace(()=>import("./user-management"));
import type {ManagedUser} from "./user-management";
import { WholesaleLanguageContext,useWholesalePreference } from "./wholesale-language";
import { translateWholesale } from "../lib/wholesale-i18n.mjs";
import { Suspense,useCallback, useEffect, useRef, useState } from "react";
import { dataDomainsForRole, DATA_DOMAIN_LABELS, hasPermission, navigationForActor, navigationForRole, PERMISSION_LABELS, permissionsForRole, ROLE_PERMISSIONS } from "../lib/permissions.mjs";

const PeopleWorkplace=lazyWorkspace(()=>import("./people-workplace"));
const ContentCenter=lazyWorkspace(()=>import("./content-center"));
const CreatorWorkspace=lazyWorkspace(()=>import("./creator-workspace"));
const CostProfit=lazyWorkspace(()=>import("./cost-profit"));
const SalesTargets=lazyWorkspace(()=>import("./sales-targets"));
const EvidenceWorkbench=lazyWorkspace(()=>import("./evidence-workbench"));
const Connections=lazyWorkspace(()=>import("./connections"));
const AgentPilot=lazyWorkspace(()=>import("./agent-pilot"));
const BusinessActions=lazyWorkspace(()=>import("./business-actions"));
const Clearance=lazyWorkspace(()=>import("./clearance"));
const Promotions=lazyWorkspace(()=>import("./promotions"));
const AfterSales=lazyWorkspace(()=>import("./after-sales"));
// Start only the selected workspace's code alongside its authorized data request.
function preloadWorkspace(page:string,view=''){
 const main:Record<string,{preload:()=>void}>={'closure-center':ClosureCenter,'warehouse-ledger':WarehouseLedger,overview:Overview,connections:Connections,'agent-pilot':AgentPilot,'domestic-distribution':DomesticDistribution,'marketing-samples':MarketingSamples,distribution:Distribution,wholesale:Wholesale,reviews:BusinessReviews,attendance:PeopleWorkplace,'finance-workbench':PeopleWorkplace,'operating-finance':OperatingFinance,'finance-sales':FinanceSalesDashboard,'content-center':ContentCenter,creators:CreatorWorkspace,'cost-profit':CostProfit,'sales-targets':SalesTargets,'business-actions':BusinessActions,clearance:Clearance,promotions:Promotions,'after-sales':AfterSales,'quality-incidents':AfterSales,'factory-stock':FactoryStock,'execution-finance':ExecutionFinance,'production-tracking':ProductionTracking,fulfillment:ProductionOrders,batches:TransportLegCard,users:UserManagement,audit:HistoryBrowser};
 if(page==='inventory'){ChannelStockTransfers.preload();InventoryCountReview.preload();}
 else if(page==='receipt')InboundReceipts.preload();
 else if(page==='monthly')MonthlyDemandEditor.preload();
 else if(page==='sales')(view==='imports'?SalesImportHistory:SalesDashboard).preload();
 else main[page]?.preload();
}
const SITES = ["马来西亚", "印尼", "泰国", "越南", "菲律宾"];
const CHANNELS = ["TikTok", "Shopee", "线下分销"];
const REQUIRED_CHANNELS = ["TikTok", "Shopee"];
const ROLE_LABEL:Record<string,string> = { 达人BD:"达人商务协作", 管理员:"全局管理", 销售:"印尼线下销售", 运营:"站点运营", 运营主管:"运营统筹", 新品开发:"新品开发", 财务:"财务测算", 供应链:"供应链协同", 工厂:"工厂生产", 海运:"跨境物流" };
const BATCH_LABEL:Record<string,string> = {
  supply_confirm:"供应链确认", factory_production:"工厂生产", channel_allocation:"渠道分配",
  sea_freight:"海运运输", port_arrived:"已到港", last_mile_delivery:"派送中",
  booking:"订舱", awaiting_order:"待下单", awaiting_factory:"待工厂接单", in_production:"生产中", customs_clearance:"清关中",
  awaiting_receipt:"等待到仓", shelf_pending:"待上架", on_shelf:"已上架",
  arrived:"已到仓（历史）", completed:"已完成",
};
const BATCH_STEPS=[
  ["supply_confirm","备货"],["factory_production","生产"],["channel_allocation","分配"],
  ["sea_freight","海运"],["port_arrived","到港"],["last_mile_delivery","派送"],
  ["awaiting_receipt","到仓"],["shelf_pending","上架确认"],["on_shelf","已上架"],
];
const MOVEMENT_TONE:Record<string,string> = { "到仓入库":"green", "销售出库":"blue", "盘点调整":"amber" };
const ALERT_TONE:Record<string,string> = { critical:"red", data:"amber", eta:"amber", warning:"amber", watch:"blue", healthy:"green" };
const NEW_PRODUCT_STAGE:Record<string,string> = { selection:"选款立项", parallel_test:"调研与种草", finance:"财务测算", sample:"打板确认", production:"首批生产", abandoned:"已放弃" };

type Identity = { loginVisit:string; userId:string; displayName:string; email:string; fullName:string|null };
// Snapshot rows come from several server-side tables and contain different fields.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string,any>;
type Snapshot = {
  module?:string; menuAccess?:{canViewPilot:boolean;canViewCostEvidence:boolean}; tasksDeferred?:boolean; productionTracking:Row[]; generatedAt:string; actor:Row; currentMonth:string; metrics:Row; inventory:Row[]; movements:Row[]; sales:Row[]; imports:Row[];
  supplyPolicies:Row[]; forecastHistory:Row[]; planChanges:Row[]; receipts:Row[]; submissions:Row[]; approvals:Row[]; batches:Row[]; skuSettings:Row[]; audit:Row[];
  users:ManagedUser[]; suggestions:Row[]; monthlyStatus:Row[]; issues:Row[]; newProductProjects:Row[];
  salesScopeStatus:Row[]; salesTopSkus:Row[]; purchaseOrders:Row[]; productionOrders:Row[];
  shipmentBatches:Row[]; shipmentReceipts:Row[];
  transportBatches:Row[]; transportReceipts:Row[]; businessPartners:Row[]; warehouses:Row[]; countRequests:CountRequest[]; myTasks:Row[];
};
type AllocationDraft = { site:string; channel:string; qty:string };
type Act = (action:string,payload:Row,success:string,onError?:(message:string)=>void)=>Promise<Row|null>;

const navItems = [
  ["connections","连接与授权","⇄"],
  ["agent-pilot","单店 Agent 试运行","◎"],
  ["closure-center","闭环工作台","✓"], ["warehouse-ledger","仓库与退货","▦"], ["operating-finance","店铺经营核算","◈"], ["finance-sales","公司销售看板","↗"], ["attendance","出勤管理","◷"], ["finance-workbench","财务工作台","▤"], ["overview","总览","◫"], ["cost-profit","成本利润透明","◈"], ["sales-targets","月度任务与贡献","◎"], ["business-actions","每日经营行动单","✓"], ["reviews","周报与月度复盘","▤"], ["clearance","月度清仓", "↓"],["promotions","零销量与优惠","↓"], ["after-sales","售后反馈","↩"], ["quality-incidents","品质与交付异常","⚑"], ["users","用户管理","♙"], ["wholesale","印尼线下销售","▣"], ["domestic-distribution","国内线下分销","▣"], ["marketing-samples","印尼 BD 寄样","◇"], ["distribution","分销管理","▣"], ["suggestions","补货驾驶舱","◎"], ["new-products","新品孵化","◇"], ["sales","销售数据","↗"], ["creators","达人与直播 BD","◉"], ["content-center","TikTok 内容中心","▷"], ["inventory","库存流水","▦"],
  ["receipt","历史到仓","↓"], ["monthly","月度计划","▤"], ["approval","审批中心","✓"], ["execution-finance","资金与采购执行","▦"], ["factory-stock","工厂成品仓","▦"], ["fulfillment","系列采购生产","▥"], ["production-tracking","备货全链路","◉"], ["batches","海运批次","⇢"],
  ["master","主数据","⌘"], ["audit","审计日志","◷"], ["permissions","权限测试","⊙"],
];
const fmt = (value:unknown) => Number(value || 0).toLocaleString("zh-CN");
const pct = (value:unknown) => `${(Number(value || 0) * 100).toFixed(0)}%`;
const days = (value:unknown) => value===null||value===undefined ? "—" : `${Number(value).toFixed(1)}天`;
const localDate = () => new Date(Date.now()+8*3600_000).toISOString().slice(0,10);
const readableDate = (value:unknown) => {
  if(!value)return "—";
  const parsed=new Date(String(value));
  return Number.isNaN(parsed.valueOf())?String(value):new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false}).format(parsed);
};
const classNames = (...values:Array<string|false|undefined>) => values.filter(Boolean).join(" ");
const permissionLabel = (key:string) => (PERMISSION_LABELS as Readonly<Record<string,string>>)[key]||key;
const isKnownRole = (role:string) => Object.prototype.hasOwnProperty.call(ROLE_PERMISSIONS,role);

const parseResponse= parseWorkspaceResponse;

const actorScope=(actor:Row)=>JSON.stringify([actor.id,actor.role,actor.site,actor.channel,actor.responsibility_unit]);
async function readWorkspace(page:string,signal:AbortSignal,mode:"page"|"tasks"="page"){
  const url=new URLSearchParams({module:page,navigation:mode});
  const response=await fetch("/api/system?"+url,{cache:"no-store",signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])});
  try{return await parseResponse(response,{snapshot:mode==="page",tasksModule:mode==="tasks"?page:""});}
  catch(error){throw Object.assign(error as Error,{status:response.status});}
}

export default function ControlTower({identity}:{identity:Identity}) {return <WorkspaceGuard><OperatorWorkspaceProvider userId={identity.userId}><ControlTowerWorkspace identity={identity}/></OperatorWorkspaceProvider></WorkspaceGuard>;}
function ControlTowerWorkspace({ identity }: { identity:Identity }) {
  const wholesaleLocale=useWholesalePreference(identity.userId);

  const {route,navigate}=useWorkspaceRoute();
  const selectedTab=route.page;
  useEffect(()=>{preloadWorkspace(selectedTab,route.view);},[selectedTab,route.view]);
  const [more,setMore]=useState(false);
  const [assistant,setAssistant]=useState<{question:string;scope:string}|null>(null);
  const [navQuery,setNavQuery]=useState("");
  const [focused,setFocused]=useState(false);
  const densityKey='lj:table-density:'+identity.userId;
  const [compact,setCompact]=useState(false);
  useEffect(()=>{
    let value=false;
    try{value=window.localStorage.getItem(densityKey)==='compact';}catch{ /* optional preference */ }
    const frame=requestAnimationFrame(()=>setCompact(value));
    return()=>cancelAnimationFrame(frame);
  },[densityKey]);
  const toggleDensity=()=>{
    setCompact(!compact);
    try{window.localStorage.setItem(densityKey,compact?'normal':'compact');}catch{ /* private browsing */ }
  };
  const searchRequested=useRef(false);
  useEffect(()=>{
    const focusSearch=()=>document.querySelector<HTMLInputElement>(window.matchMedia('(max-width:760px)').matches?'.mobile-more .nav-search input':'.sidebar .nav-search input')?.focus();
    const shortcut=(event:KeyboardEvent)=>{
      if(event.isComposing||document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]'))return;
      const typing=event.target instanceof HTMLElement&&(event.target.isContentEditable||event.target.matches('input,select,textarea'));
      if(((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k')||(event.key==='/'&&!typing&&!event.metaKey&&!event.ctrlKey&&!event.altKey)){
        event.preventDefault();
        if(window.matchMedia('(max-width:760px)').matches){searchRequested.current=true;setMore(true);if(more)focusSearch();}
        else{setFocused(false);requestAnimationFrame(focusSearch);}
      }
    };
    if(more&&searchRequested.current){focusSearch();searchRequested.current=false;}
    window.addEventListener('keydown',shortcut);return()=>window.removeEventListener('keydown',shortcut);
  },[more]);
  useEffect(()=>{
    if(!more)return;
    const mobile=window.matchMedia('(max-width:760px)'),resize=()=>{if(!mobile.matches)setMore(false);};
    mobile.addEventListener('change',resize);
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const dialog=document.querySelector<HTMLElement>('.mobile-more');
    dialog?.querySelector<HTMLInputElement>('.nav-search input')?.focus();
    const keydown=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();setMore(false);}
      if(event.key!=='Tab'||!dialog)return;
      const controls=Array.from(dialog.querySelectorAll<HTMLElement>('button:not(:disabled),input,select,[tabindex="0"]')).filter(el=>el.getClientRects().length);
      const first=controls[0],last=controls[controls.length-1];
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
    };
    window.addEventListener('keydown',keydown);return()=>{window.removeEventListener('keydown',keydown);mobile.removeEventListener('change',resize);previous?.focus();};
  },[more]);
  const [reconciliationKey,setReconciliationKey]=useState("");
  const setTab=(page:string,task:Row={})=>{if(task.reconciliationKey){setReconciliationKey(task.reconciliationKey);return true;}const moved=navigate({page,entity:task.entity||"",view:task.view||"",month:task.month||"",search:"",status:page==="sales"&&task.range==="last7"?"last7":"all"});if(moved){preloadWorkspace(page,task.view||"");setMore(false);setNavQuery("");if(page!==selectedTab||(task.view||"")!==(route.view||""))window.scrollTo({top:0,left:0,behavior:"instant"});}return moved;};
  const loader=useRef<ReturnType<typeof createWorkspaceLoader>|null>(null);
  if(!loader.current)loader.current=createWorkspaceLoader(readWorkspace);
  const taskLoader=useRef<ReturnType<typeof createWorkspaceLoader>|null>(null);
  if(!taskLoader.current)taskLoader.current=createWorkspaceLoader((page:string,signal:AbortSignal)=>readWorkspace(page,signal,"tasks"));
  const lastTasks=useRef<{scope:string;tasks:Row[];at:number}|null>(null);
  const resolvedHome=useRef("");
  const requestGeneration=useRef(0);
  const [data,setData] = useState<Snapshot|null>(null);
  const [workplaceAccess,setWorkplaceAccess]=useState<{scope:string;access:Row}|null>(null);
  const [loading,setLoading] = useState(true);
  const [busy,setBusy] = useState(false);
  const [toast,setToast] = useState("");
  const [toastKind,setToastKind]=useState<"success"|"error">("success");
  const [connectionError,setConnectionError]=useState(""),[lastSync,setLastSync]=useState("");

  const refresh = useCallback(async (force=false) => {
    if(force)requestGeneration.current++;
    const generation=requestGeneration.current;
    try {
      const result=await loader.current!.load(selectedTab,{force});
      if(!result||generation!==requestGeneration.current)return;
      const scope=actorScope(result.actor);
      if(lastTasks.current?.scope&&lastTasks.current.scope!==scope)setReconciliationKey("");
      const previous=lastTasks.current?.scope===scope?lastTasks.current:null;
      if(result.tasksDeferred){
        if(!previous)setLastSync("");
        const recent=previous&&!force&&Date.now()-previous.at<30000;
        setData({...result,myTasks:previous?.tasks||[],tasksDeferred:!recent});
      }else{
        lastTasks.current={scope,tasks:result.myTasks,at:Date.now()};
        setLastSync(new Date().toLocaleTimeString("zh-CN"));
        setData(result);
      }
      setConnectionError("");setLoading(false);
      if(selectedTab==="home"){preloadWorkspace(result.module);resolvedHome.current=result.module;navigate({page:result.module},true);}
    } catch(error) {
      if(generation!==requestGeneration.current)return;
      if([401,403].includes((error as Row)?.status)){lastTasks.current=null;setData(null);}
      setConnectionError(error instanceof Error?error.message:"更新失败");setLoading(false);throw error;
    }
  },[selectedTab,navigate]);
  useEffect(()=>{
    // The home response already contains the resolved workspace; don't fetch it twice.
    if(resolvedHome.current===selectedTab)resolvedHome.current="";
    else {resolvedHome.current="";void refresh().catch(()=>{});}
    return()=>{requestGeneration.current++;loader.current!.cancel();};
  },[refresh,selectedTab]);
  useEffect(()=>{const update=()=>{void refresh(true).catch(()=>{});};window.addEventListener('workflow-tasks-changed',update);return()=>window.removeEventListener('workflow-tasks-changed',update);},[refresh]);
  // Start navigation counts after the authorized page has mounted. Switching
  // back within the polling interval reuses only counts for this exact actor.
  useEffect(()=>{
    if(!data?.tasksDeferred||data.module!==selectedTab)return;
    const generation=requestGeneration.current;
    let current=true;
    taskLoader.current!.load(selectedTab).then((result:Snapshot|undefined)=>{
      if(!current||!result||generation!==requestGeneration.current)return;
      if(actorScope(result.actor)!==actorScope(data.actor)){
        lastTasks.current=null;setData(null);setLoading(true);void refresh(true).catch(()=>{});return;
      }
      lastTasks.current={scope:actorScope(result.actor),tasks:result.myTasks,at:Date.now()};
      setData(previous=>previous===data?{...previous,myTasks:result.myTasks,tasksDeferred:false}:previous);setLastSync(new Date().toLocaleTimeString("zh-CN"));setConnectionError("");
    }).catch((error:Error & {status:number})=>{
      if(!current||generation!==requestGeneration.current)return;
      if([401,403].includes(error.status)){lastTasks.current=null;setData(null);}
      setConnectionError(error.message);
    });
    return()=>{current=false;taskLoader.current!.cancel();};
  },[data,selectedTab,refresh]);
  useVisibleRefresh(refresh,30000,!busy,true);
  useEffect(()=>{
    if(!route.entity||data?.module!==route.page||route.page==="wholesale")return;
    return focusWorkspaceEntity(document.getElementById("workspace-content"),route.entity);
  },[route.entity,route.page,route.view,data?.module]);

  const act = useCallback(async (action:string,payload:Row,success:string,onError?:(message:string)=>void) => {
    setBusy(true);setToast("");
    try {
      const response = await fetch("/api/system", { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({action,...payload}), signal:AbortSignal.timeout(20000) });
      const result = await parseResponse(response);
      setToastKind("success");setToast(success);
      try { await refresh(true); } catch { setToast(`${success}；列表刷新失败，请刷新页面查看最新结果，勿重复提交`); }
      return result;
    } catch (error) {
      const message=error instanceof Error&&error.name==="TimeoutError"?"请求超时，尚未确认结果；请刷新页面核对该单状态，勿重复提交":error instanceof Error ? error.message : "操作失败";
      setToastKind("error");setToast(message);onError?.(message);
      return null;
    } finally { setBusy(false); }
  },[refresh]);

  const exportBackup = useCallback(async () => {
    try {
      const response = await fetch("/api/backup", {cache:"no-store"});
      const blob = await response.blob();
      if(!response.ok) {
        const result = JSON.parse(await blob.text());
        throw new Error(result.error || "备份导出失败");
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href=url;
      anchor.download=`LOONG-JUMP-全量备份-${localDate()}.tar`;
      anchor.click();
      URL.revokeObjectURL(url);
      setToastKind("success");setToast("数据库和凭证原文件完整备份已导出");
    } catch(error) {
      setToastKind("error");setToast(error instanceof Error?error.message:"备份导出失败");
    }
  },[]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""),4200);
    return () => clearTimeout(timer);
  },[toast]);

  // Show the brand only while connecting, never hold ready data for an animation.
  if (loading&&!data) return <BrandWelcome name={identity.fullName}/>;
  if (!data) return <div className="empty" style={{paddingTop:160}}><p>{connectionError||"系统暂时无法读取数据"}</p><button className="btn" onClick={()=>void refresh().catch(()=>{})}>重新连接</button></div>;
  const actor=data.actor;
  const roleNav=navigationForActor(actor);
  const tab=roleNav.includes(selectedTab)?selectedTab:roleNav[0];
  const workSection=workplaceSection(actor,tab,route.view||"");
  const areas=workspaceNavigation(actor,data.myTasks||[],{...(workplaceAccess?.scope===actorScope(actor)?workplaceAccess.access:{}),...data.menuAccess});
  const {area:activeArea,entry:activeEntry}=resolveWorkspace(areas,actor,{page:tab,view:route.view});
  const searchResults=searchWorkspaceEntries(areas,navQuery,actor,(key:string)=>translateWholesale("id",key)) as Array<(typeof areas)[number]['entries'][number]&{areaLabel:string}>;
  const areaCounts=workspaceTaskCounts(areas,actor,data.myTasks||[]);
  const taskBadge=(areaId:string)=>areaCounts[areaId]>0?<span className="nav-task-count" aria-label={`${areaCounts[areaId]}项待办`}>{areaCounts[areaId]>99?"99+":areaCounts[areaId]}</span>:null;
  const shellT=(key:string)=>translateWholesale(["wholesale","distribution","domestic-distribution","marketing-samples"].includes(tab)?wholesaleLocale.language:"zh",key);
  const useId=wholesaleLocale.language==="id"&&["wholesale","distribution","domestic-distribution","marketing-samples"].includes(tab);
  const focusLabel=useId?(focused?"Tampilkan navigasi":"Sembunyikan navigasi"):(focused?"显示侧栏":"收起侧栏");
  const densityLabel=useId?(compact?"Tabel standar":"Tabel ringkas"):(compact?"恢复标准行距":"紧凑表格");
  const pilotUnavailable=tab==='agent-pilot'&&data.menuAccess?.canViewPilot===false;
  const evidenceUnavailable=tab==='cost-profit'&&route.view==='evidence'&&data.menuAccess?.canViewCostEvidence===false;
  const currentTitle=pilotUnavailable?'经营巡检':evidenceUnavailable?'成本与结算':activeEntry?.label||navItems.find(([key])=>key===tab)?.[1]||"工作台";
  const mobileAreas=mobileWorkspaces(areas,actor.role,activeArea?.id);
  const openArea=(area:typeof activeArea)=>{const target=area.id===activeArea?.id&&activeEntry?activeEntry:area.entries[0];return setTab(target.page,{view:target.view});};
  const wake= wakeQuestion(navQuery);
  const openAssistant=(question="")=>{setMore(false);setNavQuery("");setAssistant({question,scope:actorScope(actor)});};
  const startCollapsed=tab==="wholesale"&&["leads","whatsapp","biteship","xendit","kpi"].includes(route.view||"");
  const reminder=<LoginTaskReminder key={JSON.stringify([actorScope(actor),identity.loginVisit,tab,startCollapsed])} startCollapsed={startCollapsed}
    scope={actorScope(actor)} visit={identity.loginVisit} name={actor.name} allowed={roleNav} tasks={data.myTasks}
    ready={data.module===selectedTab && !data.tasksDeferred && !connectionError} failed={Boolean(connectionError)}
    areas={areas} actor={actor} go={setTab}/>;
  const navigation=(surface:string)=><>
    <div className="nav-search"><WorkspaceIcon name="search"/><input aria-label={shellT("搜索工作区")} placeholder={shellT("搜索功能")} value={navQuery} onChange={event=>setNavQuery(event.target.value)} onKeyDown={e=>{if(e.key==="Escape"){e.preventDefault();setNavQuery("");}if(e.key==="Enter"&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){if(wake!==null){e.preventDefault();openAssistant(wake);}else if(navQuery.trim()&&searchResults.length===1){e.preventDefault();setTab(searchResults[0].page,{view:searchResults[0].view});}}}}/>{!navQuery&&surface==="desktop"&&<kbd aria-hidden="true">/</kbd>}{navQuery&&<button aria-label={shellT("清除搜索")} onClick={()=>setNavQuery("")}><WorkspaceIcon name="close"/></button>}</div>
    <WorkspaceNavigationScroll activeKey={`${activeArea?.id}:${activeEntry?.id}`} query={navQuery} t={shellT}>
     <div className="workspace-area-nav" data-surface={surface}>{navQuery.trim()?<>
      <p className="workspace-search-count" role="status">{shellT("搜索结果")} · {searchResults.length}</p>
      {searchResults.map(entry=><button key={entry.id} className={classNames("nav-button workspace-search-result",activeEntry?.id===entry.id&&"active")} aria-current={activeEntry?.id===entry.id?'page':undefined} onClick={()=>setTab(entry.page,{view:entry.view})}><span className="nav-label">{shellT(entry.label)}<small>{shellT(entry.areaLabel)}</small></span></button>)}
      {wake!==null?<button className="nav-button" onClick={()=>openAssistant(wake)}>询问{assistantName}</button>:!searchResults.length&&<div className="nav-no-results">{shellT("没有匹配的工作区")}<button onClick={()=>setNavQuery("")}>{shellT("清除搜索")}</button></div>}
     </>:areas.map(area=><button key={area.id} className={classNames("nav-button",activeArea?.id===area.id&&"active")} aria-current={activeArea?.id===area.id?'page':undefined} onClick={()=>openArea(area)}><span className="nav-icon"><WorkspaceIcon name={area.icon}/></span><span className="nav-label">{shellT(area.label)}</span>{taskBadge(area.id)}</button>)}</div>
    </WorkspaceNavigationScroll>
  </>;

  return <SkuImagesProvider key={`${actor.id}|${actor.role}|${actor.site}|${actor.channel}`} role={actor.role}><div className="app-shell" data-density={compact?"compact":"normal"} data-focus-mode={focused} data-workspace={tab} lang={["wholesale","distribution","domestic-distribution","marketing-samples"].includes(tab)&&wholesaleLocale.language==="id"?"id":"zh-CN"}>
    <a className="workspace-skip" href="#workspace-content">{shellT("跳到工作内容")}</a>
    <aside className="sidebar" id="workspace-sidebar">
      <div className="brand"><img className="brand-logo" src="/loong-jump-logo-white.png" alt="LOONG JUMP"/></div>
      <nav className="nav" aria-label={shellT("系统导航")}>{navigation("desktop")}</nav>
      <details className="account" onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))event.currentTarget.open=false;}} onKeyDown={event=>{if(event.key==="Escape"){event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus();}}}>
        <summary aria-label={shellT("账号信息")}><div className="account-profile"><div className="account-avatar" aria-hidden="true">{String(actor.name||"L").slice(0,1)}</div><div><strong title={actor.name}>{actor.name}</strong><span>{shellT(actor.role)}</span></div></div><WorkspaceIcon name="chevron"/></summary>
        <div className="account-popover"><strong>{actor.name}</strong><span>{shellT(actor.role)} · {actor.site ? `${shellT(actor.site)} / ${actor.channel||""}` : shellT(ROLE_LABEL[actor.role])}</span><span className="account-email">{identity.email}</span>
          {identity.userId!=="local-admin" && <a className="account-signout" onClick={()=>forgetTabReminder(actorScope(actor))} href="/signout-with-chatgpt?return_to=%2F"><WorkspaceIcon name="logout"/>{shellT("退出登录")}</a>}
        </div>
      </details>
    </aside>
    <main className="main" inert={more||undefined}>
      <header className="topbar">
        <div className="workspace-breadcrumb">
          <button type="button" className="chrome-control focus-toggle" title={focusLabel} aria-label={focusLabel} aria-expanded={!focused} aria-controls="workspace-sidebar" onClick={()=>setFocused(!focused)}><WorkspaceIcon name="sidebar"/></button>
          <span className="breadcrumb-section">{shellT(activeArea?.label||"工作台")}</span><WorkspaceIcon name="chevron"/><h2>{shellT(currentTitle)}</h2></div>
        <div className="workspace-top-actions">
          <OperatorWorkspaceSelect/>
          <button type="button" className="chrome-control density-toggle" title={densityLabel} aria-label={densityLabel} aria-pressed={compact} onClick={toggleDensity}><WorkspaceIcon name={compact?"row-expand":"row-contract"}/></button>
          <button type="button" className="btn employee-launch" aria-haspopup="dialog" onClick={()=>openAssistant()}>{assistantName}</button>
          {hasPermission(actor.role,"backup.export")&&<button className="btn" onClick={exportBackup}>{shellT("导出备份")}</button>}
          <span className={`status-pill ${connectionError?"connection-failed":""}`} role="status" title={connectionError||`${shellT(hasIndependentLedger(selectedTab)?"导航已更新":"工作区已更新")} ${lastSync||"—"}`}>{connectionError?shellT("更新失败 · 数据可能已过时"):data.module!==tab?shellT("正在读取当前工作区…"):data.tasksDeferred?shellT("正在更新导航待办") :shellT(hasIndependentLedger(selectedTab)?"导航已同步":"已同步")}</span>{connectionError&&<button className="btn danger" onClick={()=>void refresh().catch(()=>{})}>{shellT("重新连接")}</button>}
        </div>
      </header>
      {assistant && assistant.scope===actorScope(actor) && <Suspense fallback={<p role="status">正在打开小品同学…</p>}><EmployeeAssistant key={tab} initialQuestion={assistant.question} page={tab} pageTitle={shellT(currentTitle)} close={()=>setAssistant(null)} go={(page,view,month,entity)=>{if(roleNav.includes(page)){setAssistant(null);setTab(page,{view,month,entity});}}}/></Suspense>}
      {activeArea&&<WorkspaceAreaTabs area={activeArea} selected={activeEntry} onNavigate={setTab} t={shellT}/>}
      <div className="content" id="workspace-content" tabIndex={-1}>
        {createElement("workplace-season",{mode:tab==="overview"?"overview":"compact",lang:useId?"id":"zh-CN"})}
        <script async type="module" src="/workplace-season.js"/>
        {tab!=="overview" && reminder}<PendingStatus floating active={busy&&!toast} label={shellT("正在处理…")}/><WorkspaceBoundary key={tab}>{data.module&&data.module!==tab&&!(tab===selectedTab&&hasIndependentLedger(tab))?<div className="panel workspace-loading" role="status">{connectionError?<p>{connectionError}</p>:<WorkspacePending key={tab} onRetry={()=>void refresh(true).catch(()=>{})}/>}</div>:<>
        {actor.role==="运营" && (!actor.site || !actor.channel) && <div className="notice warn">当前账号尚未绑定站点和渠道，请联系管理员在“用户管理”中完成分配后再录入业务数据。</div>}
        {tab==="domestic-distribution" && <WholesaleLanguageContext.Provider value={wholesaleLocale}><DomesticDistribution initialView={route.view} initialOrderId={route.entity} onChanged={()=>refresh(true)}/></WholesaleLanguageContext.Provider>}
        {tab==="marketing-samples" && <WholesaleLanguageContext.Provider value={wholesaleLocale}><MarketingSamples key={route.entity} onChanged={()=>refresh(true)}/></WholesaleLanguageContext.Provider>}
        {tab==="distribution" && <WholesaleLanguageContext.Provider value={wholesaleLocale}><Distribution route={route} navigate={navigate} onChanged={()=>refresh(true)}/></WholesaleLanguageContext.Provider>}
        {tab==="wholesale" && <WholesaleLanguageContext.Provider value={wholesaleLocale}><Wholesale actor={actor} onChanged={()=>refresh(true)} route={route} navigate={navigate}/></WholesaleLanguageContext.Provider>}
        {tab==="connections" && <Connections key={JSON.stringify([route.view,route.search,route.entity])} initialBatchId={route.entity} stockSite={route.view==='stock'?route.search:''}/>}
        {pilotUnavailable&&<div className="panel"><h3>当前账号未关联巡检店铺</h3><p>请管理员在经营巡检中核对试点店铺和负责人。</p><button className="btn" onClick={()=>setTab(roleNav.includes('overview')?'overview':'creators')}>返回工作区</button></div>}
        {tab==="agent-pilot" && !pilotUnavailable && <AgentPilot initialId={route.entity}/>}
        {tab==="reviews" && <BusinessReviews initialView={route.view} initialDate={route.entity}/>}
        {["attendance","finance-workbench"].includes(tab) && <WholesaleLanguageContext.Provider value={wholesaleLocale}><PeopleWorkplace onAccessChange={access=>setWorkplaceAccess(old=>old?.scope===actorScope(actor)&&JSON.stringify(old.access)===JSON.stringify(access)?old:{scope:actorScope(actor),access})} navigationViews={areas.flatMap(area=>area.entries).filter(entry=>entry.page===tab).map(entry=>entry.view)} key={JSON.stringify([tab,route.month])} initialMonth={route.month} requestId={route.entity} section={workSection} onSectionChange={section=>setTab(tab,{view:section})} view={tab==="attendance"?"attendance":"finance"}/></WholesaleLanguageContext.Provider>}
        {tab==="content-center" && <ContentCenter key={route.entity} initialId={route.entity} tasks={data.myTasks.filter(t=>t.tab===tab)}/>}
        {tab==="creators" && <CreatorWorkspace key={route.entity} initialId={route.entity}/>}
        {evidenceUnavailable&&<div className="panel"><h3>当前账号未开通成本账册</h3><p>如需查看批次成本或结算凭据，请联系管理员核对账册授权。</p><button className="btn" onClick={()=>setTab('cost-profit',{view:actor.role==='供应链'?'information':'products'})}>{actor.role==='供应链'?'查看商品资料':'查看商品成本'}</button></div>}
        {tab==="cost-profit" && !evidenceUnavailable && <CostProfit navigationManaged key={route.view+route.entity+route.month} role={actor.role} initialView={route.view} initialSku={route.entity} initialMonth={route.month}/>}
        {tab==="operating-finance" && <OperatingFinance initialMonth={route.month}/>}
        {tab==="finance-sales" && <FinanceSalesDashboard key={JSON.stringify([route.month,route.entity])} initialReviewId={route.entity} initialMonth={route.month} onMonthChange={month=>setTab("finance-sales",{month})}/>}
        {tab==="sales-targets" && <SalesTargets key={route.month} initialMonth={route.month} personal={route.view==='compass'} onNavigate={(page,view,month)=>setTab(page,{view,month})}/>}
        {tab==="business-actions" && route.view==='evidence' && <EvidenceWorkbench key={route.entity} initialKey={route.entity} site="" channel="" refresh="" standalone/>}
        {tab==="business-actions" && route.view!=='evidence' && <BusinessActions key={route.entity} initialId={route.entity} actor={actor}/>}
        {tab==="clearance" && <Clearance initialMonth={route.month} initialId={route.entity} initialView={route.view}/>}
        {tab==="promotions" && <Promotions initialId={route.entity}/>}
        {["after-sales","quality-incidents"].includes(tab) && <AfterSales key={tab+route.month+route.entity} kind="all" initialMonth={route.month} initialId={route.entity}/>}
        {tab==="overview" && <Overview data={data} go={setTab} allowed={roleNav} reminder={reminder}/>}
        {tab==="suggestions" && <Suggestions data={data} act={act} busy={busy}/>}
        {tab==="new-products" && <NewProducts key={route.entity} initialId={route.entity} data={data} act={act} busy={busy}/>}
        {["sales","suggestions"].includes(tab)&&route.view!=="dashboard"&&["管理员","供应链","运营","运营主管"].includes(actor.role)&&<div className="notice info"><span>五站 TikTok／Shopee：查看近30天零销量、有库存的商品及日报缺口</span> <button className="btn" onClick={()=>setTab("promotions")}>零销量预警与优惠申请 →</button></div>}
        {tab==="sales" && route.view==='imports' && <SalesImportHistory key={route.entity} initialSearch={route.entity} data={data} act={act} busy={busy}/>}
        {tab==="sales" && route.view==='dashboard' && <SalesDashboard key={route.month+route.status} initialLast7={route.status==="last7"} actor={actor} refreshToken={data.generatedAt} initialMonth={route.month} initialFxMode="reference"/>}
        {tab==="sales" && !['imports','dashboard'].includes(route.view||'') && <SalesImport data={data} act={act} busy={busy}/>}
        {tab==="inventory" && <Inventory data={data} act={act} busy={busy} scope={route.entity&&route.view==="source"?{site:route.search,channel:route.status==="all"?"":route.status,sku:route.entity}:null} clearScope={()=>setTab("inventory")} onChanged={()=>refresh(true)}/>}
        {tab==="receipt" && <Receipt data={data} act={act} busy={busy}/>}
        {tab==="monthly" && <Monthly data={data} act={act} busy={busy} route={route} onRefresh={()=>refresh(true)}/>}
        {tab==="approval" && <Approvals data={data} act={act} busy={busy} goInventory={scope=>{navigate({page:"inventory",view:"source",entity:scope.sku,search:scope.site,status:scope.channel,month:""});}} goWholesale={()=>setTab("wholesale")}/>}
        {tab==="closure-center" && <ClosureCenter key={JSON.stringify([route.view,route.entity])} initialQueue={route.entity} canSync={roleNav.includes("connections")}/>}
        {tab==="warehouse-ledger" && <WarehouseLedger key={JSON.stringify([route.view,route.entity,route.search])}/>}
        {tab==="factory-stock" && <FactoryStock/>}
        {tab==="execution-finance" && <ExecutionFinance/>}
        {tab==="production-tracking" && <ProductionTracking/>}
        {tab==="fulfillment" && <Fulfillment key={actorScope(actor)} dispatchView={route.view==="dispatch"} goDispatch={()=>setTab("fulfillment",{view:"dispatch",entity:"dispatch-orders"})} data={data} act={act} busy={busy} onRefresh={()=>refresh(true)}/>}
        {tab==="batches" && <Batches key={route.entity} initialId={route.entity} goDispatch={()=>setTab("fulfillment",{view:"dispatch",entity:"dispatch-orders"})} data={data} act={act} busy={busy}/>}
        {tab==="master" && <MasterData data={data} act={act} busy={busy}/>}
        {tab==="audit" && <Audit data={data}/>}
        {tab==="users" && <UserManagement users={data.users} actorId={actor.id} act={act} busy={busy} onCreated={()=>refresh(true)}/>}
        {tab==="permissions" && <PermissionTest data={data}/>}
      </>}</WorkspaceBoundary></div>
      {reconciliationKey&&<Suspense fallback={<p role="status">正在读取任务…</p>}><AssignedReconciliation key={actorScope(actor)+reconciliationKey} caseKey={reconciliationKey} onClose={()=>setReconciliationKey("")} onSaved={()=>{lastTasks.current=null;void refresh(true);}}/></Suspense>}
    </main>
    {more&&<div className="mobile-more" role="dialog" aria-modal="true" aria-label={shellT("更多工作区")}><div className="panel-head"><h3>{shellT("全部工作区")}</h3><button className="btn" aria-label={shellT("关闭导航")} onClick={()=>setMore(false)}><WorkspaceIcon name="close"/>{shellT("关闭")}</button></div>{navigation("mobile")}</div>}
    <nav className="mobile-nav workspace-mobile-nav" style={{gridTemplateColumns:`repeat(${mobileAreas.length+1},minmax(0,1fr))`}} aria-label={shellT("移动端导航")}>
      {mobileAreas.map(area=><button key={area.id} className={classNames("nav-button",activeArea?.id===area.id&&"active")} aria-current={activeArea?.id===area.id?'page':undefined} onClick={()=>openArea(area)}><WorkspaceIcon name={area.icon}/><span>{shellT(area.label)}</span>{taskBadge(area.id)}</button>)}
      <button className={classNames("nav-button",more&&"active")} aria-expanded={more} onClick={()=>setMore(!more)}><WorkspaceIcon name="more"/><span>{shellT("全部")}</span></button>
    </nav>
    {toast && <div className={"toast lj-result-toast "+toastKind} role={toastKind==="error"?"alert":"status"}>{toastKind==="success"&&<SuccessMark/>}<span>{shellT(toast)}</span></div>}
  </div></SkuImagesProvider>;
}

function BrandWelcome({name}:{name:string|null}) {
  return <section className="welcome-screen" aria-busy="true" aria-labelledby="welcome-title">
    <div className="welcome-orbit orbit-one" aria-hidden="true"/>
    <div className="welcome-orbit orbit-two" aria-hidden="true"/>
    <div className="welcome-stars" aria-hidden="true"/>
    <div className="welcome-card">
      <div className="welcome-brand"><img className="welcome-logo" src="/loong-jump-logo-white.png" alt="LOONG JUMP"/></div>
      <div className="welcome-rule"><i/><span>欢迎回来</span><i/></div>
      <h1 id="welcome-title">{name&&!name.includes('@')?name+'，你好！':'很高兴见到你！'}</h1>
      <p>{createElement('workplace-daily',null,'今天，也很高兴和你一起开工。')}</p><script async type="module" src="/workplace-welcome.js"/>
      <p className="welcome-enter">正在读取工作区，即将自动进入</p>
      <div className="welcome-state"><span/>正在载入运营数据</div>
      <div className="welcome-progress" aria-hidden="true"><i/></div>
    </div>
    <footer>销售 · 库存 · 备货 · 生产 · 跨境运输 · 到仓</footer>
  </section>;
}

function PageHead({title,desc,children}:{title:string;desc:string;children?:React.ReactNode}) {
  return <div className="page-head"><div><h3>{title}</h3>{desc&&<ContextHelp title="业务说明">{desc}</ContextHelp>}</div>{children}</div>;
}
function Panel({title,desc,children,action,context=false,collapsible=false,lazyBody=true}:{title:string;desc?:string;context?:boolean;children:React.ReactNode;action?:React.ReactNode;collapsible?:boolean;lazyBody?:boolean}) {
  const [opened,setOpened]=useState(false);
  if(collapsible)return <details className="panel disclosure-panel" onToggle={lazyBody?event=>{if(event.currentTarget.open)setOpened(true);}:undefined}><summary><span><strong>{title}</strong>{desc&&<small>{desc}</small>}</span><span className="disclosure-hint" aria-hidden="true">⌄</span></summary>{(!lazyBody||opened)&&<div className="disclosure-body">{action}<WorkspaceBoundary compact>{children}</WorkspaceBoundary></div>}</details>;
  return <section className="panel"><div className="panel-head"><div><h4>{title}</h4>{desc&&(context?<p>{desc}</p>:<ContextHelp title="说明">{desc}</ContextHelp>)}</div>{action}</div><WorkspaceBoundary compact>{children}</WorkspaceBoundary></section>;
}
function Pill({children,tone="blue"}:{children:React.ReactNode;tone?:string}) { return <span className={`pill ${tone}`}>{children}</span>; }
function Empty({children}:{children:React.ReactNode}) { return <div className="empty">{children}</div>; }


function supplyKey(row:Row) { return `${row.site}|${row.channel}|${row.sku}`; }

// Limit mounted table rows and thumbnail requests; filtering always searches the full authorized snapshot.
function SkuTablePage({rows,children}:{rows:Row[];children:(visible:Row[])=>React.ReactNode}){
  const [query,setQuery]=useState(""),[page,setPage]=useState(0);
  const term=query.trim().toLowerCase();
  const matches=term?rows.filter(row=>[row.sku,row.name,row.site,row.channel].some(value=>String(value??"").toLowerCase().includes(term))):rows;
  const pageSize=50,pages=Math.max(1,Math.ceil(matches.length/pageSize)),current=Math.min(page,pages-1);
  return <>
    {(rows.length>pageSize||query)&&<div className="maintenance-actions">
      <input aria-label="筛选清单" type="search" placeholder="搜索 SKU、商品、站点或渠道" value={query} onChange={event=>{setQuery(event.target.value);setPage(0);}}/>
      <span aria-live="polite">共 {matches.length} 条 · 第 {current+1} / {pages} 页</span>
      <button className="btn" disabled={current===0} onClick={()=>setPage(current-1)}>上一页</button>
      <button className="btn" disabled={current+1>=pages} onClick={()=>setPage(current+1)}>下一页</button>
    </div>}
    {term&&!matches.length?<Empty>没有符合筛选条件的 SKU</Empty>:children(matches.slice(current*pageSize,(current+1)*pageSize))}
  </>;
}
function SalesTrendChart({row}:{row:Row}) {
  const series:Array<{date:string;qty:number|null;observedQty?:number}> = row?.dailySeries||[];
  if(!series.length) return <Empty>暂无连续销售数据</Empty>;
  const width=780,height=232,padX=38,padTop=18,padBottom=34,innerW=width-padX*2,innerH=height-padTop-padBottom;
  const rolling=series.map((_,index)=>{
    const values=series.slice(Math.max(0,index-6),index+1);
    return values.length===7&&values.every(item=>item.qty!=null)?values.reduce((sum,item)=>sum+Number(item.qty),0)/7:null;
  });
  const maxValue=Math.max(1,...series.map(item=>Number(item.qty||0)),...rolling.map(v=>v??0));
  const slot=innerW/series.length,barWidth=Math.max(4,slot*.56);
  const y=(value:number)=>padTop+innerH-(value/maxValue)*innerH;
  const path=rolling.map((value,index)=>value==null?"":`${index&&rolling[index-1]!=null?"L":"M"} ${padX+slot*(index+.5)} ${y(value)}`).join(" ");
  return <div className="trend-chart">
    <div className="chart-legend"><span><i className="legend-sales"/>完整日销量（空缺非零）</span><span><i className="legend-average"/>完整7日滚动日均</span><strong>预测日均 {row.forecastDaily==null?"待核实":Number(row.forecastDaily).toFixed(1)}</strong></div>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${row.site}${row.channel}${row.sku}近56天销量趋势`}>
      <title>{row.site} {row.channel} {row.sku} 近56天销量趋势</title>
      {[0,.5,1].map(ratio=><g key={ratio}><line x1={padX} x2={width-padX} y1={padTop+innerH*ratio} y2={padTop+innerH*ratio} className="chart-grid"/><text x={padX-7} y={padTop+innerH*ratio+4} textAnchor="end" className="chart-label">{Math.round(maxValue*(1-ratio))}</text></g>)}
      {series.map((item,index)=>item.qty==null?null:<rect key={item.date} x={padX+slot*index+(slot-barWidth)/2} y={y(Number(item.qty||0))} width={barWidth} height={Math.max(0,padTop+innerH-y(Number(item.qty||0)))} rx="2" className="chart-bar"/>)}
      <path d={path} className="chart-line"/>
      {series.map((item,index)=>[0,13,27,41,55].includes(index)?<text key={item.date} x={padX+slot*(index+.5)} y={height-9} textAnchor="middle" className="chart-label">{item.date.slice(5)}</text>:null)}
    </svg>
  </div>;
}

function SupplyCoverage({rows}:{rows:Row[]}) {
  if(!rows.length) return <Empty>暂无可展示的站点SKU</Empty>;
  return <div className="coverage-list">{rows.slice(0,8).map(row=>{
    const stock=Math.max(0,Number(row.qty||0)),sea=Math.max(0,Number(row.seaInTransit||0)),production=Math.max(0,Number(row.productionInProgress||0));
    const scale=Math.max(1,Number(row.targetQty||0),stock+sea+production);
    return <div className="coverage-row" key={supplyKey(row)}>
      <div className="coverage-name"><strong><SkuLabel sku={row.sku}/></strong><span>{row.site} · {row.channel}</span></div>
      <div className="coverage-visual">
        <div className="coverage-track" aria-label={`${row.sku}目标${row.targetQty==null?"待核实":fmt(row.targetQty)}件，库存${fmt(row.qty)}件，海运${fmt(sea)}件，生产中${fmt(production)}件`}>
          <i className="coverage-stock" style={{width:`${stock/scale*100}%`}}/><i className="coverage-sea" style={{width:`${sea/scale*100}%`}}/><i className="coverage-production" style={{width:`${production/scale*100}%`}}/>
          {row.targetQty!=null&&<b className="coverage-target" style={{left:`${Math.min(99,Number(row.targetQty||0)/scale*100)}%`}} title={`目标库存位 ${fmt(row.targetQty)}`}/>}
        </div>
        <div className="coverage-meta"><span>库存 {fmt(row.qty)}</span><span>海运 {fmt(sea)}</span><span>生产中 {fmt(production)}</span><span>目标 {row.targetQty==null?"待核实":fmt(row.targetQty)}</span></div>
      </div>
      <div className="coverage-action"><Pill tone={ALERT_TONE[row.alertLevel]||"blue"}>{row.alertLabel}</Pill><strong>生产 {row.suggestedProduction==null?"待核实":fmt(row.suggestedProduction)}</strong></div>
    </div>;
  })}</div>;
}

function Suggestions({data,act,busy}:{data:Snapshot;act:Act;busy:boolean}) {
  const actor=data.actor;
  const [selectedKey,setSelectedKey]=useState(data.suggestions[0]?supplyKey(data.suggestions[0]):"");
  const [setting,setSetting]=useState({sku:"",name:"",productSeries:"",supplierName:"",factoryName:"",productType:"老款",unitPrice:"0",productionLeadDays:"21",seaLeadDays:"35",reviewCycleDays:"7",serviceLevel:"0.95",minOrderQty:"1",orderMultiple:"1",cartonQty:"1",unitVolumeCbm:"0"});
  const [creatingSku,setCreatingSku]=useState(false),[createdSkus,setCreatedSkus]=useState<Row[]>([]),[skuNotice,setSkuNotice]=useState('');
  const skuCatalog=[...data.skuSettings,...createdSkus.filter(s=>!data.skuSettings.some(r=>r.sku===s.sku))];
  const selected=data.suggestions.find(row=>supplyKey(row)===selectedKey)||data.suggestions[0];
  const effectiveSelectedKey=selected?supplyKey(selected):"";
  const hasInitialTrend=Array.isArray(selected?.dailySeries);
  const [trend,setTrend]=useState<Row|null>(null),[trendError,setTrendError]=useState("");
  useEffect(()=>{setTrendError("");if(!effectiveSelectedKey||hasInitialTrend)return;const abort=new AbortController();setTrend(null);fetch(`/api/system?forecastTrend=${encodeURIComponent(effectiveSelectedKey)}`,{cache:"no-store",signal:abort.signal}).then(parseResponse).then(v=>setTrend({...v,key:effectiveSelectedKey})).catch(e=>{if(e.name!=="AbortError")setTrendError(e.message)});return()=>abort.abort();},[effectiveSelectedKey,data.generatedAt,hasInitialTrend]);
  const loadSetting=(row:Row)=>{
    setSetting({sku:row.sku,name:row.name||"",productSeries:row.product_series==="待归类"?"":row.product_series||"",supplierName:row.supplier_name||"",factoryName:row.factory_name||"",productType:row.product_type||"老款",unitPrice:String(row.unit_price??0),productionLeadDays:String(row.production_lead_days??21),seaLeadDays:String(row.sea_lead_days??35),reviewCycleDays:String(row.review_cycle_days??7),serviceLevel:String(row.service_level??.95),minOrderQty:String(row.min_order_qty??1),orderMultiple:String(row.order_multiple??1),cartonQty:String(row.carton_qty??1),unitVolumeCbm:String(row.unit_volume_cbm??0)});
  };
  const chooseSetting=(sku:string)=>{const row=skuCatalog.find(item=>item.sku===sku);if(row)loadSetting(row);};
  const m=data.metrics;
  return <>
    <PageHead title="补货与生产驾驶舱" desc="每日销量驱动，按站点＋渠道＋SKU独立判断断货、补货和生产时点">
      <div className="replenishment-actions"><ReplenishmentExport snapshot={data}/><Pill tone={m.actionAlertCount?"red":"green"}>{m.actionAlertCount?`${m.actionAlertCount}项供应风险`:"供应覆盖正常"}</Pill></div>
    </PageHead>
    <ReplenishmentHistory actor={actor as {role:string}} currentMonth={data.currentMonth} refreshToken={data.generatedAt}/>
    <div className="model-strip">
      <div><span>需求速度</span><strong>线上 7／21／56 天加权，批发按复购测算</strong></div><b>×</b><div><span>覆盖周期</span><strong>生产＋海运＋复盘周期</strong></div><b>＋</b><div><span>安全库存</span><strong>销量波动 × 服务水平</strong></div><b>－</b><div><span>供应链库存位</span><strong>库存＋海运＋生产中</strong></div>
    </div>
    <div className="metrics">
      <div className="metric"><div className="label">{m.inventorySource==="qianyi"?"可安排渠道份额":"当前库存"}</div><div className="value">{m.inventorySource==="qianyi"&&!m.inventoryKnown?"待同步":fmt(m.inventoryQty)}</div><div className="foot">{m.inventorySource==="qianyi"?`已返回部分 · ${m.inventoryUnknown} 项待同步`:"实际可售库存"}</div></div>
      <div className="metric"><div className="label">海运在途</div><div className="value">{fmt(m.seaTransitQty)}</div><div className="foot">须维护预计到仓日期</div></div>
      <div className="metric"><div className="label">生产中</div><div className="value">{fmt(m.productionInProgressQty)}</div><div className="foot">尚未进入海运的批次</div></div>
      <div className="metric"><div className="label">建议启动生产</div><div className="value" style={{color:m.suggestedProductionQty?"var(--amber)":undefined}}>{fmt(m.suggestedProductionQty)}</div><div className="foot">已核实缺口合计 · {m.forecastPendingCount||0} 项待核实</div></div>
    </div>
    {actor.role==="运营" && <Panel title="提交本月备货需求" desc="系统建议可调整；调整原因与最终提交量一并存档">
      <MonthlyDemandEditor key={`${actor.id}|${data.currentMonth}|${actor.site}|${actor.channel}`} actor={actor} month={data.currentMonth} submissions={data.submissions} suggestions={data.suggestions} skuSettings={data.skuSettings} act={act} busy={busy}/>
    </Panel>}
    <Panel title="供应覆盖图" desc="横向比较最需关注的站点SKU；竖线为目标库存位">
      <div className="coverage-legend"><span><i className="stock"/>当前库存</span><span><i className="sea"/>海运在途</span><span><i className="production"/>生产中</span><span><i className="target"/>目标库存位</span></div>
      <SupplyCoverage rows={data.suggestions}/>
    </Panel>
    <Panel context title="56天销量趋势" desc={selected?`${selected.site} · ${selected.channel} · ${selected.sku}｜数据可信度：${selected.confidence}（已导入${selected.dataDays}天）`:"先录入销售数据"} action={data.suggestions.length?<select className="compact-select" aria-label="选择趋势SKU" value={effectiveSelectedKey} onChange={event=>setSelectedKey(event.target.value)}>{data.suggestions.map(row=><option key={supplyKey(row)} value={supplyKey(row)}>{row.site} · {row.channel} · {row.sku}</option>)}</select>:undefined}>
      {hasInitialTrend?<SalesTrendChart row={selected}/>:trendError?<p role="alert">{trendError}</p>:selected?trend?.key===effectiveSelectedKey?<SalesTrendChart row={{...selected,...trend}}/>:<p role="status">正在读取所选SKU趋势…</p>:<Empty>请先录入库存和每日销售数据</Empty>}
    </Panel>
    {selected&&<ForecastEvidence row={{...selected,...(trend?.key===effectiveSelectedKey?trend:{})}}/>}
    <Panel title="动态建议清单" desc="海运补货量解决运输周期缺口；启动生产量覆盖生产＋海运全周期">
      <SkuTablePage rows={data.suggestions}>{visible=><div className="table-wrap"><table className="supply-table"><thead><tr><th>状态</th><th>站点/渠道</th><th>SKU</th><th className="num">线上 7 日日均</th><th className="num">趋势</th><th className="num">库存/可售天数</th><th className="num">海运/ETA</th><th className="num">生产中</th><th className="num">建议海运补货</th><th className="num">建议启动生产</th></tr></thead>
      <tbody>{data.suggestions.length===0?<tr><td colSpan={10}><Empty>请先录入库存和销售数据，系统将自动形成动态建议</Empty></td></tr>:visible.map((r)=><tr key={supplyKey(r)}><td><Pill tone={ALERT_TONE[r.alertLevel]||"blue"}>{r.alertLabel}</Pill><div className="cell-note">{r.alertReason}</div></td><td>{r.site}<br/><span className="cell-note">{r.channel}</span></td><td><strong><SkuLabel sku={r.sku}/></strong><br/><span className="cell-note">{r.name||"—"}</span></td><td className="num">{Number(r.avg7).toFixed(1)}</td><td className="num" style={{color:r.trendRate>=.2?"var(--blue)":r.trendRate<0?"var(--green)":undefined}}>{r.previous7>0?`${r.trendRate>=0?"+":""}${pct(r.trendRate)}`:"—"}</td><td className="num" style={{color:r.qty<0?"var(--red)":undefined}}>{r.qty==null?"待同步":fmt(r.qty)}<div className="cell-note">{days(r.stockCoverDays)}</div></td><td className="num">{fmt(r.seaInTransit)}<div className="cell-note">{r.nextSeaEta||"未填写ETA"}</div></td><td className="num">{fmt(r.productionInProgress)}</td><td className="num">{r.suggestedReplenishment==null?"待核实":fmt(r.suggestedReplenishment)}</td><td className="num"><strong>{r.suggestedProduction==null?"待核实":fmt(r.suggestedProduction)}</strong><div className="cell-note">目标 {r.targetQty==null?"待核实":fmt(r.targetQty)}</div></td></tr>)}</tbody></table></div>}</SkuTablePage>
    </Panel>
    {hasPermission(actor.role,"sku.manage")&&<Panel collapsible title="SKU系列与供应参数" desc="产品系列是供应链合并下单、工厂合并生产的必要依据">
      <div className="sku-catalog-toolbar"><div><strong>商品建档与供应资料</strong><p>首次入系统先新增 SKU，已有商品选择后维护参数。</p></div><button type="button" className="btn primary" disabled={busy||creatingSku} onClick={()=>{setCreatingSku(true);setSkuNotice('');}}>＋ 新增 SKU</button></div>
      {creatingSku&&<SkuCreate catalog={skuCatalog} act={act} busy={busy} source="settings" onCancel={()=>setCreatingSku(false)} onCreated={row=>{setCreatedSkus(list=>[...list.filter(s=>s.sku!==row.sku),row]);loadSetting(row);setCreatingSku(false);setSkuNotice(`${row.sku} 已建档并选中，请在下方完善供应商、工厂及供应参数。`);}}/>}
      {skuNotice&&<p className="notice info" role="status">{skuNotice}</p>}
      {data.skuSettings.some(row=>!row.product_series||row.product_series==="待归类")&&<div className="notice warn">还有 <strong>{data.skuSettings.filter(row=>!row.product_series||row.product_series==="待归类").length}</strong> 个SKU未归入产品系列。涉及这些SKU的月度计划会暂停进入审批。</div>}
      <div className="form-grid">
        <Field label="选择已有SKU"><select value={skuCatalog.some(row=>row.sku===setting.sku)?setting.sku:""} onChange={event=>chooseSetting(event.target.value)}><option value="">选择后自动带出参数</option>{skuCatalog.map(row=><option key={row.sku} value={row.sku}>{row.sku} · {row.product_series||"待归类"}</option>)}</select></Field>
        <Field label="SKU（已建档编码）"><input value={setting.sku} readOnly placeholder="先选择已有 SKU 或点击新增 SKU"/></Field>
        <Field label="商品名称"><input value={setting.name} onChange={e=>setSetting({...setting,name:e.target.value})}/></Field>
        <Field label="产品系列（必填）"><input value={setting.productSeries} onChange={e=>setSetting({...setting,productSeries:e.target.value})} placeholder="例如：城市通勤包系列"/></Field>
        <Field label="供应商（主数据）"><select value={setting.supplierName} onChange={e=>setSetting({...setting,supplierName:e.target.value})}><option value="">请选择</option>{data.businessPartners.filter(row=>row.type==="supplier"&&Number(row.active)).map(row=><option key={row.id}>{row.name}</option>)}</select></Field>
        <Field label="生产工厂（主数据）"><select value={setting.factoryName} onChange={e=>setSetting({...setting,factoryName:e.target.value})}><option value="">请选择</option>{data.businessPartners.filter(row=>row.type==="factory"&&Number(row.active)).map(row=><option key={row.id}>{row.name}</option>)}</select></Field>
        <Field label="商品类型"><select value={setting.productType} onChange={e=>setSetting({...setting,productType:e.target.value})}><option>老款</option><option>新品</option></select></Field>
        <Field label="参考售价（人民币）"><input type="number" min="0" value={setting.unitPrice} onChange={e=>setSetting({...setting,unitPrice:e.target.value})}/></Field>
        <Field label="生产周期（天）"><input type="number" min="1" max="180" value={setting.productionLeadDays} onChange={e=>setSetting({...setting,productionLeadDays:e.target.value})}/></Field>
        <Field label="海运周期（天）"><input type="number" min="1" max="180" value={setting.seaLeadDays} onChange={e=>setSetting({...setting,seaLeadDays:e.target.value})}/></Field>
        <Field label="复盘周期（天）"><input type="number" min="1" max="30" value={setting.reviewCycleDays} onChange={e=>setSetting({...setting,reviewCycleDays:e.target.value})}/></Field>
        <Field label="目标服务水平"><select value={setting.serviceLevel} onChange={e=>setSetting({...setting,serviceLevel:e.target.value})}><option value="0.90">90%</option><option value="0.95">95%（推荐）</option><option value="0.98">98%</option><option value="0.99">99%</option></select></Field>
        <Field label="最小起订量 MOQ"><input type="number" min="1" value={setting.minOrderQty} onChange={e=>setSetting({...setting,minOrderQty:e.target.value})}/></Field>
        <Field label="下单倍数"><input type="number" min="1" value={setting.orderMultiple} onChange={e=>setSetting({...setting,orderMultiple:e.target.value})}/></Field>
        <Field label="每箱数量"><input type="number" min="1" value={setting.cartonQty} onChange={e=>setSetting({...setting,cartonQty:e.target.value})}/></Field>
        <Field label="单件体积（m³）"><input type="number" min="0" step="0.0001" value={setting.unitVolumeCbm} onChange={e=>setSetting({...setting,unitVolumeCbm:e.target.value})}/></Field>
      </div>
      <div className="form-actions"><button className="btn primary" disabled={busy||!setting.sku||!setting.productSeries||!setting.supplierName||!setting.factoryName} onClick={()=>act("saveSkuSetting",{...setting,unitPrice:Number(setting.unitPrice),productionLeadDays:Number(setting.productionLeadDays),seaLeadDays:Number(setting.seaLeadDays),reviewCycleDays:Number(setting.reviewCycleDays),serviceLevel:Number(setting.serviceLevel),minOrderQty:Number(setting.minOrderQty),orderMultiple:Number(setting.orderMultiple),cartonQty:Number(setting.cartonQty),unitVolumeCbm:Number(setting.unitVolumeCbm)},"SKU系列与供应参数已保存")}>保存参数</button></div>
    </Panel>}
    {["管理员","供应链","运营","运营主管"].includes(actor.role)&&<Panel collapsible title="供应参数与预测复盘" desc="按SKU维护交期、需求修正与复盘结果"><ForecastSettings data={data} act={act} busy={busy}/></Panel>}
  </>;
}

const NPI_STEPS=[
  {key:"selection",label:"1 选款立项",owner:"新品开发＋管理层",duration:"3天"},
  {key:"research",label:"2 运营调研",owner:"五站双渠道运营",duration:"3天"},
  {key:"seeding",label:"3 内容种草",owner:"运营主管＋运营",duration:"7天"},
  {key:"finance",label:"4 财务测算",owner:"财务",duration:"2天"},
  {key:"sample",label:"5 打板确认",owner:"工厂＋新品＋运营",duration:"10天"},
  {key:"production",label:"6 首批生产",owner:"供应链＋工厂",duration:"30＋3天"},
];

function npiStepState(project:Row,index:number) {
  const current:Record<string,number>={selection:0,parallel_test:1,finance:3,sample:4,production:5,abandoned:6};
  const active=current[project.stage]??0;
  if(project.stage==="parallel_test"&&(index===1||index===2)) return "active";
  if(project.stage==="abandoned") return "stopped";
  return index<active?"complete":index===active?"active":"pending";
}

function NewProducts({initialId,data,act,busy}:{initialId:string;data:Snapshot;act:Act;busy:boolean}) {
  const actor=data.actor,projects=data.newProductProjects||[];
  const [supplyUserId,setSupplyUserId]=useState("");
  const [selectedId,setSelectedId]=useState(initialId||projects[0]?.id||"");
  const selected=projects.find(project=>project.id===selectedId)||projects[0];
  const effectiveId=selected?.id||"";
  const [start,setStart]=useState({cycleMonth:data.currentMonth,sku:"",name:"",firstBatchQty:"3000"});
  const [candidate,setCandidate]=useState({developerReason:"",evidenceRef:"",conclusion:"建议进入测试"});
  const [scope,setScope]=useState({site:actor.site||SITES[0],channel:actor.channel||"TikTok"});
  const [research,setResearch]=useState({sellingStatus:"已有人销售",competitorCount:"",priceMin:"",priceMax:"",estimatedMonthlySales:"",competitorLinks:"",conclusion:"建议继续"});
  const [seeding,setSeeding]=useState({contentCount:"",views:"",likes:"",comments:"",addToCart:"",inquiries:"",conclusion:"建议继续"});
  const [finance,setFinance]=useState({currency:"IDR",exchangeRateToCny:"0.00045",materialCost:"",unitCost:"",plannedPrice:"",platformFeeRate:"0.10",paymentFeeRate:"0.02",refundRate:"0.03",taxRate:"0",importDutyRate:"0",logisticsCost:"",adCost:"",fixedCost:"",targetGrossMarginRate:"0.40",conclusion:"毛利达到目标"});
  const [sample,setSample]=useState({sampleRef:"",appearanceResult:"通过",qualityResult:"通过",note:"",conclusion:"建议量产"});
  const [developmentConfirmation,setDevelopmentConfirmation]=useState("");
  const [operationsConfirmation,setOperationsConfirmation]=useState("");
  const [allocations,setAllocations]=useState<AllocationDraft[]>([{site:SITES[0],channel:"TikTok",qty:""}]);
  const [finalFirstBatchQty,setFinalFirstBatchQty]=useState("");
  const record=(stageKey:string,scopeKey="global")=>selected?.records?.find((row:Row)=>row.stage_key===stageKey&&row.scope_key===scopeKey);
  const decide=async(decision:string,withAllocations=false)=>{
    if(!selected)return;
    const promptLabel=decision==="continue"?"请输入继续进入下一阶段的决策理由":decision==="reprice"?"请输入重新定价原因":"请输入放弃原因";
    const note=window.prompt(promptLabel);
    if(!note)return;
    await act("decideNewProduct",{projectId:selected.id,decision,note,supplyUserId,finalFirstBatchQty:withAllocations?Number(finalFirstBatchQty||selected.recommended_first_batch_qty||selected.first_batch_qty):undefined,allocations:withAllocations?allocations.map(row=>({...row,qty:Number(row.qty)})):undefined},decision==="continue"?"新品已进入下一阶段":decision==="reprice"?"新品已退回重新定价":"新品项目已停止并存档");
  };
  const financePreview=(()=>{const price=Number(finance.plannedPrice)*Number(finance.exchangeRateToCny),net=price*(1-Number(finance.refundRate)-Number(finance.taxRate)),landed=Number(finance.unitCost)+Number(finance.logisticsCost)+Number(finance.unitCost)*Number(finance.importDutyRate),contribution=net-price*(Number(finance.platformFeeRate)+Number(finance.paymentFeeRate))-landed-Number(finance.adCost);return {contribution,margin:price>0?contribution/price:0,breakEven:contribution>0?Math.ceil(Number(finance.fixedCost)/contribution):null};})();
  const allocationTotal=allocations.reduce((sum,row)=>sum+(Number(row.qty)||0),0);
  const canScope=["管理员","运营","运营主管"].includes(actor.role);
  const thisMonthCount=projects.filter(project=>project.cycle_month===data.currentMonth).length;
  return <>
    <PageHead title="新品孵化与首批备货" desc="管理员每月7号发起；22天完成打板判断，通过后自动生成首批生产批次">
      <Pill tone={thisMonthCount?"green":"red"}>{thisMonthCount?`本月已发起 ${thisMonthCount} 款`:"本月待发起"}</Pill>
    </PageHead>
    <div className="notice info"><strong>固定节奏：</strong>7号发起 → 选款3天 → 调研3天与种草7天并行 → 财务2天 → 打板10天 → 首批生产30天＋交付确认。种草差或毛利不达标时必须提前止损。</div>
    {actor.role==="管理员"&&<Panel collapsible title="发起本月新品测试" desc="同一SKU每月只能发起一次；首批计划默认3000件，可按实际调整">
      <div className="form-grid">
        <Field label="测试月份"><input type="month" value={start.cycleMonth} disabled/></Field>
        <Field label="新品SKU"><input value={start.sku} onChange={event=>setStart({...start,sku:event.target.value})}/></Field>
        <Field label="新品名称"><input value={start.name} onChange={event=>setStart({...start,name:event.target.value})}/></Field>
        <Field label="首批计划数量"><input type="number" min="1" max="100000" value={start.firstBatchQty} onChange={event=>setStart({...start,firstBatchQty:event.target.value})}/></Field>
      </div>
      <div className="form-actions"><button className="btn primary" disabled={busy||!start.sku||!start.name} onClick={()=>act("startNewProductTest",{...start,firstBatchQty:Number(start.firstBatchQty)},"本月新品测试已发起")}>发起新品测试</button></div>
    </Panel>}
    <Panel title="新品项目">
      {projects.length===0?<Empty>本月7号后由管理员发起第一款新品测试</Empty>:<div className="npi-project-list">{projects.map(project=><button key={project.id} className={classNames("npi-project-card",effectiveId===project.id&&"active")} onClick={()=>setSelectedId(project.id)}><span>{project.cycle_month}</span><strong><SkuLabel sku={project.sku} preview={false}/> · {project.name}</strong><small>{NEW_PRODUCT_STAGE[project.stage]||project.stage}｜首批 {fmt(project.first_batch_qty)} 件</small>{project.overdue&&<em>已逾期</em>}</button>)}</div>}
    </Panel>
    {selected&&<>
      <Panel context title={`${selected.sku} 六阶段进度`} desc={`当前节点：${NEW_PRODUCT_STAGE[selected.stage]||selected.stage}｜截止：${readableDate(selected.current_due_at)}`}>
        <div className="npi-flow">{NPI_STEPS.map((step,index)=>{const state=npiStepState(selected,index);return <div key={step.key} className={`npi-step ${state}`}><div><span>{state==="complete"?"✓":state==="active"?"●":state==="stopped"?"×":"○"}</span><b>{step.label}</b></div><small>{step.owner}</small><strong>{step.duration}</strong></div>})}</div>
        {selected.status==="abandoned"&&<div className="notice error" style={{marginTop:14}}>已停止：{selected.abandon_reason}</div>}
        {selected.stage==="production"&&<div className="notice info" style={{marginTop:14}}>已生成系列生产单 <strong>{selected.production_batch_id}</strong>，当前状态：{selected.productionOrder?.status==="completed"?"已完工":selected.productionOrder?.status==="completed_with_variance"?"差异完工":"等待工厂生产"}。完工后由供应链创建海运批次。</div>}
      </Panel>
      {selected.stage==="selection"&&selected.status==="active"&&<div className="grid-2 npi-action-grid">
        <Panel title="阶段1 选款立项" desc="新品开发提交候选款SKU和开发理由">
          {["管理员","新品开发"].includes(actor.role)?<>
            <div className="form-grid">
              <Field label="开发理由" span={4}><textarea value={candidate.developerReason} onChange={event=>setCandidate({...candidate,developerReason:event.target.value})} placeholder="市场趋势、竞品对标、客户反馈或现有产品空缺"/></Field>
              <Field label="参考资料编号" span={2}><input value={candidate.evidenceRef} onChange={event=>setCandidate({...candidate,evidenceRef:event.target.value})}/></Field>
              <Field label="开发结论" span={2}><input value={candidate.conclusion} onChange={event=>setCandidate({...candidate,conclusion:event.target.value})}/></Field>
            </div>
            <div className="form-actions"><button className="btn primary" disabled={busy||candidate.developerReason.length<5} onClick={()=>act("submitNewProductStage",{projectId:selected.id,stageKey:"candidate",...candidate},"候选款开发理由已提交")}>提交候选款</button></div>
          </>:<Empty>等待新品开发提交候选款资料</Empty>}
        </Panel>
        <Panel title="管理层决策" desc="通过后阶段2和阶段3并行启动">
          {record("candidate")?<div className="stage-summary"><strong>开发理由</strong><p>{record("candidate").data.developerReason}</p><span>{record("candidate").actor_name} · {readableDate(record("candidate").submitted_at)}</span></div>:<Empty>尚未提交候选款资料</Empty>}
          {actor.role==="管理员"&&<div className="form-actions"><button className="btn danger" disabled={busy} onClick={()=>decide("abandon")}>放弃</button><button className="btn primary" disabled={busy||!record("candidate")} onClick={()=>decide("continue")}>通过选款</button></div>}
        </Panel>
      </div>}
      {selected.stage==="parallel_test"&&selected.status==="active"&&<>
        <Panel context title="五站双渠道测试矩阵" desc={`调研 ${selected.researchCount}/10（截止 ${readableDate(selected.researchDueAt)}）｜种草 ${selected.seedingCount}/10（截止 ${readableDate(selected.current_due_at)}）`}>
          <div className="npi-matrix">{SITES.map(site=><div key={site}><strong>{site}</strong>{REQUIRED_CHANNELS.map(channel=>{const key=`${site}|${channel}`;return <span key={key}>{channel}<i className={record("research",key)?"done":""}>调研</i><i className={record("seeding",key)?"done":""}>种草</i></span>})}</div>)}</div>
        </Panel>
        {canScope&&<div className="grid-2 npi-action-grid">
          <Panel title="阶段2 运营市场调研" desc="3天内完成平台、价格带、竞品和预估销量">
            <div className="form-grid">
              <Field label="站点"><select disabled={actor.role==="运营"} value={scope.site} onChange={event=>setScope({...scope,site:event.target.value})}>{SITES.map(site=><option key={site}>{site}</option>)}</select></Field>
              <Field label="渠道"><select disabled={actor.role==="运营"} value={scope.channel} onChange={event=>setScope({...scope,channel:event.target.value})}>{REQUIRED_CHANNELS.map(channel=><option key={channel}>{channel}</option>)}</select></Field>
              <Field label="市场销售状态"><select value={research.sellingStatus} onChange={event=>setResearch({...research,sellingStatus:event.target.value})}><option>已有人销售</option><option>暂未发现</option><option>不确定</option></select></Field>
              <Field label="主要竞品数"><input type="number" min="0" value={research.competitorCount} onChange={event=>setResearch({...research,competitorCount:event.target.value})}/></Field>
              <Field label="价格带最低"><input type="number" min="0" value={research.priceMin} onChange={event=>setResearch({...research,priceMin:event.target.value})}/></Field>
              <Field label="价格带最高"><input type="number" min="0" value={research.priceMax} onChange={event=>setResearch({...research,priceMax:event.target.value})}/></Field>
              <Field label="预估月销量"><input type="number" min="0" value={research.estimatedMonthlySales} onChange={event=>setResearch({...research,estimatedMonthlySales:event.target.value})}/></Field>
              <Field label="调研结论"><input value={research.conclusion} onChange={event=>setResearch({...research,conclusion:event.target.value})}/></Field>
              <Field label="竞品链接" span={4}><textarea value={research.competitorLinks} onChange={event=>setResearch({...research,competitorLinks:event.target.value})}/></Field>
            </div>
            <div className="form-actions"><button className="btn primary" disabled={busy||!research.competitorCount||!research.conclusion} onClick={()=>act("submitNewProductStage",{projectId:selected.id,stageKey:"research",...scope,...research,competitorCount:Number(research.competitorCount),priceMin:Number(research.priceMin),priceMax:Number(research.priceMax),estimatedMonthlySales:Number(research.estimatedMonthlySales)},"运营调研已提交")}>提交调研</button></div>
          </Panel>
          <Panel title="阶段3 内容/素材测试" desc="TikTok记录内容兴趣指标；Shopee记录素材曝光、点击、加购和咨询">
            <div className="form-grid">
              <Field label="内容数量"><input type="number" min="1" value={seeding.contentCount} onChange={event=>setSeeding({...seeding,contentCount:event.target.value})}/></Field>
              <Field label="曝光/播放"><input type="number" min="0" value={seeding.views} onChange={event=>setSeeding({...seeding,views:event.target.value})}/></Field>
              <Field label="点赞"><input type="number" min="0" value={seeding.likes} onChange={event=>setSeeding({...seeding,likes:event.target.value})}/></Field>
              <Field label="评论"><input type="number" min="0" value={seeding.comments} onChange={event=>setSeeding({...seeding,comments:event.target.value})}/></Field>
              <Field label="加购"><input type="number" min="0" value={seeding.addToCart} onChange={event=>setSeeding({...seeding,addToCart:event.target.value})}/></Field>
              <Field label="咨询"><input type="number" min="0" value={seeding.inquiries} onChange={event=>setSeeding({...seeding,inquiries:event.target.value})}/></Field>
              <Field label="测试结论" span={2}><input value={seeding.conclusion} onChange={event=>setSeeding({...seeding,conclusion:event.target.value})}/></Field>
            </div>
            <div className="form-actions"><button className="btn primary" disabled={busy||!seeding.contentCount||!seeding.conclusion} onClick={()=>act("submitNewProductStage",{projectId:selected.id,stageKey:"seeding",...scope,...seeding,contentCount:Number(seeding.contentCount),views:Number(seeding.views),likes:Number(seeding.likes),comments:Number(seeding.comments),addToCart:Number(seeding.addToCart),inquiries:Number(seeding.inquiries)},"内容种草测试已提交")}>提交种草数据</button></div>
          </Panel>
        </div>}
        {["管理员","运营主管"].includes(actor.role)&&<div className="form-actions npi-gate-actions"><button className="btn danger" disabled={busy} onClick={()=>decide("abandon")}>测试效果差 放弃</button><button className="btn primary" disabled={busy||selected.researchCount<10||selected.seedingCount<10} onClick={()=>decide("continue")}>数据齐全 进入财务测算</button></div>}
      </>}
      {selected.stage==="finance"&&selected.status==="active"&&<div className="grid-2 npi-action-grid">
        <Panel title="阶段4 财务测算" desc="系统自动计算贡献毛利、毛利率和盈亏平衡销量">
          {["管理员","财务"].includes(actor.role)?<>
            <div className="form-grid">
              <Field label="材料成本"><input type="number" min="0" value={finance.materialCost} onChange={event=>setFinance({...finance,materialCost:event.target.value})}/></Field>
              <Field label="销售币种"><select value={finance.currency} onChange={event=>setFinance({...finance,currency:event.target.value})}><option>CNY</option><option>MYR</option><option>IDR</option><option>THB</option><option>VND</option><option>PHP</option></select></Field>
              <Field label="兑人民币汇率"><input type="number" min="0" step="0.000001" value={finance.exchangeRateToCny} onChange={event=>setFinance({...finance,exchangeRateToCny:event.target.value})}/></Field>
              <Field label="单位总成本"><input type="number" min="0" value={finance.unitCost} onChange={event=>setFinance({...finance,unitCost:event.target.value})}/></Field>
              <Field label="计划售价"><input type="number" min="0" value={finance.plannedPrice} onChange={event=>setFinance({...finance,plannedPrice:event.target.value})}/></Field>
              <Field label="平台费率"><input type="number" min="0" max="1" step=".01" value={finance.platformFeeRate} onChange={event=>setFinance({...finance,platformFeeRate:event.target.value})}/></Field>
              <Field label="支付费率"><input type="number" min="0" max="1" step=".01" value={finance.paymentFeeRate} onChange={event=>setFinance({...finance,paymentFeeRate:event.target.value})}/></Field>
              <Field label="预计退款率"><input type="number" min="0" max="1" step=".01" value={finance.refundRate} onChange={event=>setFinance({...finance,refundRate:event.target.value})}/></Field>
              <Field label="税费率"><input type="number" min="0" max="1" step=".01" value={finance.taxRate} onChange={event=>setFinance({...finance,taxRate:event.target.value})}/></Field>
              <Field label="进口关税率"><input type="number" min="0" max="1" step=".01" value={finance.importDutyRate} onChange={event=>setFinance({...finance,importDutyRate:event.target.value})}/></Field>
              <Field label="单件物流成本"><input type="number" min="0" value={finance.logisticsCost} onChange={event=>setFinance({...finance,logisticsCost:event.target.value})}/></Field>
              <Field label="单件广告成本"><input type="number" min="0" value={finance.adCost} onChange={event=>setFinance({...finance,adCost:event.target.value})}/></Field>
              <Field label="前期固定投入"><input type="number" min="0" value={finance.fixedCost} onChange={event=>setFinance({...finance,fixedCost:event.target.value})}/></Field>
              <Field label="目标毛利率"><input type="number" min=".01" max=".99" step=".01" value={finance.targetGrossMarginRate} onChange={event=>setFinance({...finance,targetGrossMarginRate:event.target.value})}/></Field>
              <Field label="财务结论" span={4}><input value={finance.conclusion} onChange={event=>setFinance({...finance,conclusion:event.target.value})}/></Field>
            </div>
            <div className="finance-preview"><span>单件贡献 <strong>{financePreview.contribution.toFixed(2)}</strong></span><span>测算毛利率 <strong>{pct(financePreview.margin)}</strong></span><span>盈亏平衡 <strong>{financePreview.breakEven===null?"不可达":`${fmt(financePreview.breakEven)}件`}</strong></span></div>
            <div className="form-actions"><button className="btn primary" disabled={busy||!finance.plannedPrice||!finance.unitCost} onClick={()=>act("submitNewProductStage",{projectId:selected.id,stageKey:"finance",...finance,...Object.fromEntries(Object.entries(finance).filter(([key])=>!["conclusion","currency"].includes(key)).map(([key,value])=>[key,Number(value)]))},"财务测算已提交，并生成首批数量建议")}>提交财务测算</button></div>
          </>:<Empty>等待财务提交成本与毛利测算</Empty>}
        </Panel>
        <Panel title="继续或止损" desc="毛利低于本项目目标时，只能重新定价或放弃">
          {record("finance")?.data.submitted?<p>财务测算已提交</p>:record("finance")?<div className="stage-summary"><strong>测算结果</strong><p>毛利率 {pct(record("finance").data.grossMarginRate)}｜目标 {pct(record("finance").data.targetGrossMarginRate)}｜盈亏平衡 {record("finance").data.breakEvenQty===null?"不可达":`${fmt(record("finance").data.breakEvenQty)}件`}</p><span>{record("finance").actor_name} · {readableDate(record("finance").submitted_at)}</span></div>:<Empty>尚未提交测算</Empty>}
          {actor.role==="管理员"&&<div className="form-actions"><button className="btn danger" disabled={busy} onClick={()=>decide("abandon")}>放弃</button><button className="btn" disabled={busy||!record("finance")} onClick={()=>decide("reprice")}>重新定价</button><button className="btn primary" disabled={busy||!record("finance")} onClick={()=>decide("continue")}>进入打板</button></div>}
        </Panel>
      </div>}
      {selected.stage==="sample"&&selected.status==="active"&&<div className="grid-2 npi-action-grid">
        <Panel title="阶段5 打板确认" desc="工厂提交样品结果，新品开发与运营主管分别确认">
          {["管理员","工厂"].includes(actor.role)?<>
            <div className="form-grid">
              <Field label="样品/打板编号" span={2}><input value={sample.sampleRef} onChange={event=>setSample({...sample,sampleRef:event.target.value})}/></Field>
              <Field label="外观结果"><select value={sample.appearanceResult} onChange={event=>setSample({...sample,appearanceResult:event.target.value})}><option>通过</option><option>不通过</option></select></Field>
              <Field label="质量结果"><select value={sample.qualityResult} onChange={event=>setSample({...sample,qualityResult:event.target.value})}><option>通过</option><option>不通过</option></select></Field>
              <Field label="样品说明" span={4}><input value={sample.note} onChange={event=>setSample({...sample,note:event.target.value})}/></Field>
            </div>
            <div className="form-actions"><button className="btn primary" disabled={busy||!sample.sampleRef||!sample.note} onClick={()=>act("submitNewProductStage",{projectId:selected.id,stageKey:"sample",...sample},"打板结果已提交")}>提交打板结果</button></div>
          </>:<Empty>等待工厂提交实物样品结果</Empty>}
          <div className="sample-confirmations">
            <div><Pill tone={(record("sample_development")?.source_version===record("sample")?.version?record("sample_development"):null)?"green":"red"}>{(record("sample_development")?.source_version===record("sample")?.version?record("sample_development"):null)?"新品开发已确认":"新品开发待确认"}</Pill>{["管理员","新品开发"].includes(actor.role)&&!(record("sample_development")?.source_version===record("sample")?.version?record("sample_development"):null)&&<><input value={developmentConfirmation} onChange={event=>setDevelopmentConfirmation(event.target.value)} placeholder="填写确认意见"/><button className="btn" disabled={busy||!developmentConfirmation} onClick={()=>act("submitNewProductStage",{projectId:selected.id,stageKey:"sample_development",confirmationNote:developmentConfirmation,conclusion:"确认通过"},"新品开发确认已记录")}>确认</button></>}</div>
            <div><Pill tone={(record("sample_operations")?.source_version===record("sample")?.version?record("sample_operations"):null)?"green":"red"}>{(record("sample_operations")?.source_version===record("sample")?.version?record("sample_operations"):null)?"运营主管已确认":"运营主管待确认"}</Pill>{["管理员","运营主管"].includes(actor.role)&&!(record("sample_operations")?.source_version===record("sample")?.version?record("sample_operations"):null)&&<><input value={operationsConfirmation} onChange={event=>setOperationsConfirmation(event.target.value)} placeholder="填写确认意见"/><button className="btn" disabled={busy||!operationsConfirmation} onClick={()=>act("submitNewProductStage",{projectId:selected.id,stageKey:"sample_operations",confirmationNote:operationsConfirmation,conclusion:"确认通过"},"运营主管确认已记录")}>确认</button></>}</div>
          </div>
        </Panel>
        <Panel context title="首批备货数量与分配" desc={`系统建议 ${fmt(selected.recommended_first_batch_qty||selected.first_batch_qty)} 件；管理员确认最终数量后生成正式采购生产单`}>
          <Field label="最终首批数量"><input type="number" min="1" value={finalFirstBatchQty||String(selected.recommended_first_batch_qty||selected.first_batch_qty)} onChange={event=>setFinalFirstBatchQty(event.target.value)}/></Field>
          {allocations.map((row,index)=><div className="allocation-line" key={index}><select value={row.site} onChange={event=>setAllocations(allocations.map((item,i)=>i===index?{...item,site:event.target.value}:item))}>{SITES.map(site=><option key={site}>{site}</option>)}</select><select value={row.channel} onChange={event=>setAllocations(allocations.map((item,i)=>i===index?{...item,channel:event.target.value}:item))}>{REQUIRED_CHANNELS.map(channel=><option key={channel}>{channel}</option>)}</select><input aria-label="分配数量" type="number" min="1" value={row.qty} onChange={event=>setAllocations(allocations.map((item,i)=>i===index?{...item,qty:event.target.value}:item))}/>{index===0?<button className="btn" onClick={()=>setAllocations([...allocations,{site:SITES[0],channel:"Shopee",qty:""}])}>＋</button>:<button className="btn danger" onClick={()=>setAllocations(allocations.filter((_,i)=>i!==index))}>－</button>}</div>)}
          <div className={classNames("notice",allocationTotal===Number(finalFirstBatchQty||selected.recommended_first_batch_qty||selected.first_batch_qty)?"info":"warn")}>已分配 {fmt(allocationTotal)} / {fmt(finalFirstBatchQty||selected.recommended_first_batch_qty||selected.first_batch_qty)} 件</div>
          {actor.role==="管理员"&&<SupplyPicker users={data.users} value={supplyUserId} onChange={setSupplyUserId}/>}
          {actor.role==="管理员"&&<div className="form-actions"><button className="btn danger" disabled={busy} onClick={()=>decide("abandon")}>打板不通过 放弃</button><button className="btn primary" disabled={busy||!record("sample")||!(record("sample_development")?.source_version===record("sample")?.version?record("sample_development"):null)||!(record("sample_operations")?.source_version===record("sample")?.version?record("sample_operations"):null)||allocationTotal!==Number(finalFirstBatchQty||selected.recommended_first_batch_qty||selected.first_batch_qty)} onClick={()=>decide("continue",true)}>确认打板并生成采购生产单</button></div>}
        </Panel>
      </div>}
    </>}
  </>;
}

function Field({label,children,span}:{label:string;children:React.ReactNode;span?:number}) { return <div className={classNames("field",span===2&&"span-2",span===4&&"span-4")}><label>{label}{children}</label></div>; }

function SalesImport({data,act,busy}:{data:Snapshot;act:Act;busy:boolean}) {
  const actor=data.actor;
  const [form,setForm]=useState({businessDate:new Date(Date.parse(localDate())-86400000).toISOString().slice(0,10),site:actor.site||SITES[0],channel:actor.channel||"TikTok",sourceBatchRef:"",reportKind:"complete"});
  const [fullDayConfirmed,setFullDayConfirmed]=useState(false);
  const [dayConfirmed,setDayConfirmed]=useState(false),[dayNote,setDayNote]=useState("");
  useEffect(()=>{setDayConfirmed(false);setDayNote("");setFullDayConfirmed(false);},[form.businessDate,form.site,form.channel,form.reportKind]);
  const [manual,setManual]=useState({sku:"",name:"",qty:"",unitPrice:"",amount:"",adCost:"",currency:SITE_CURRENCIES[actor.site as keyof typeof SITE_CURRENCIES]||"MYR"});
  const addManual=async()=>{
    const result=await act("salesImport",{...form,reportKind:"partial",rows:[{...manual,qty:Number(manual.qty)}],fileName:"手工录入",importKey:`manual|${form.businessDate}|${form.site}|${form.channel}|${crypto.randomUUID()}`},"销售已录入并统一扣减库存");
    if(!result)return;
    setManual({...manual,sku:"",name:"",qty:"",unitPrice:"",amount:"",adCost:""});
  };
  const canImport=hasPermission(actor.role,"sales.import");
  const updated=data.salesScopeStatus.filter(row=>row.updatedExpected).length;
  return <>
    <PageHead title={canImport?"每日销售数据导入":"销售数据监控"} desc={canImport?`${actor.site} · ${actor.channel}｜由当前站点运营每日批量导入，系统自动扣减库存并更新补货建议`:"销售数据仅由各站点运营每日导入；可在此查看销量、销售额与广告费用，并按岗位权限维护错误批次"}>
      <Pill tone={updated===data.salesScopeStatus.length?"green":"red"}>昨日报完整 {updated}/{data.salesScopeStatus.length}</Pill>
    </PageHead>
    {!canImport&&<SalesDashboard actor={actor} refreshToken={data.generatedAt}/>}
    <Panel title="每日销售更新状态" desc="完整日报或零销售确认后才完成；部分销售和费用补录仍显示待核对">
      <div className="sales-scope-grid">{data.salesScopeStatus.map(row=><div className={classNames("sales-scope-card",row.updatedExpected?"updated":"pending")} key={`${row.site}-${row.channel}`}><div><strong>{row.site}</strong><span>{row.channel}</span></div><Pill tone={row.updatedExpected?"green":"red"}>{row.updatedExpected?"日报已完整":row.importedExpected?"已导入 · 待核对":"昨日待导入"}</Pill><b>{row.expectedDate} · {fmt(row.salesExpected)}件</b><small>7天 {fmt(row.sales7Qty)}件｜最近 {row.lastSaleDate||"无记录"}</small></div>)}</div>
    </Panel>
    {canImport&&<>
    <Panel title="导入 Excel / CSV" desc="同日同站点渠道的 SKU 销量只记一次；半天转全天请修订原批次，不能换文件追加">
      <div className="form-grid">
        <Field label="文件覆盖范围"><select value={form.reportKind} onChange={e=>setForm({...form,reportKind:e.target.value})}><option value="complete">完整销售日报（默认，该日首次导入）</option><option value="partial">部分日报（补齐用修订）</option><option value="cost">仅广告费用补录</option></select></Field>
        <Field label="销售日期"><input type="date" value={form.businessDate} onChange={e=>setForm({...form,businessDate:e.target.value})}/></Field>
        <Field label="站点"><select disabled={actor.role==="运营"} value={form.site} onChange={e=>setForm({...form,site:e.target.value})}>{SITES.map(s=><option key={s}>{s}</option>)}</select></Field>
        <Field label="渠道"><select disabled={actor.role==="运营"} value={form.channel} onChange={e=>setForm({...form,channel:e.target.value})}>{REQUIRED_CHANNELS.map(s=><option key={s}>{s}</option>)}</select></Field>
        <Field label="平台报表/订单批次号"><input value={form.sourceBatchRef} onChange={e=>setForm({...form,sourceBatchRef:e.target.value})} placeholder="必填，用于识别重复数据"/></Field>
      </div>
      {form.reportKind==="complete"&&<label className="report-toggle"><input type="checkbox" checked={fullDayConfirmed} onChange={e=>setFullDayConfirmed(e.target.checked)}/>已核对当地全天报表；未勾选或当天尚未结束时，只保存为部分日报，不参与正式预测</label>}
      <TableImport kind="sales" busy={busy} defaults={{currency:SITE_CURRENCIES[form.site as keyof typeof SITE_CURRENCIES]}} contextKey={JSON.stringify(form)} confirmLabel="确认导入销售并扣库" description="每行填写SKU、销量、成交单价或销售额、投放成本、币种（默认站点本币）。销售额优先于单价×销量；金额使用英文小数点、最多两位小数。未提供金额或成本请留空，明确无投放填0；有投放未出单可填销量0。无法取得SKU广告成本时留空，在下方“渠道广告总费用”登记当天总费用。SKU成本只填写可准确归属的费用，不要把整店成本复制到每行。" onApply={async(rows,meta)=>{
        if(form.sourceBatchRef.trim().length<3)throw Error("请先填写至少3个字符的平台报表/订单批次号");
        return Boolean(await act("salesImport",{...form,fullDayConfirmed,rows,...meta,importKey:`file|${form.businessDate}|${form.site}|${form.channel}|${meta.fileHash}`},"销售已导入，库存流水同步生成"));
      }}/>
    </Panel>
    <Panel title="确认日报完整 / 零销售" desc="分批导入完成后，在这里确认该日所有销售已核对。后续新增或冲销销量会自动恢复待核对状态；费用补录不影响确认。">
      <div className="form-grid"><Field label="核对日期"><strong>{form.businessDate} · {form.site} · {form.channel}</strong></Field><Field label="核对依据" span={2}><input value={dayNote} onChange={e=>setDayNote(e.target.value)} placeholder="平台日报编号、ERP核对记录或零销售说明"/></Field></div>
      <label className="report-toggle"><input type="checkbox" checked={dayConfirmed} onChange={e=>setDayConfirmed(e.target.checked)}/>我已核对该日全部销售；无销售时确认该日为零销售</label>
      <div className="form-actions"><button className="btn primary" disabled={busy||!dayConfirmed||dayNote.trim().length<4} onClick={async()=>{if(await act("confirmSalesDay",{...form,confirmed:dayConfirmed,note:dayNote},"该日销售完整度已确认")){setDayConfirmed(false);setDayNote("");}}}>确认该日销售完整</button></div>
    </Panel>
    <Panel collapsible title="单条销售录入" desc="与批量导入一致：销售记录、库存余额和库存流水同时写入">
      <div className="form-grid">
        <Field label="SKU"><input value={manual.sku} onChange={e=>setManual({...manual,sku:e.target.value})}/>{manual.sku&&<SkuLabel sku={manual.sku} preview={false}/>}</Field>
        <Field label="商品名称"><input value={manual.name} onChange={e=>setManual({...manual,name:e.target.value})}/></Field>
        <Field label="销量"><input type="number" min="0" value={manual.qty} onChange={e=>setManual({...manual,qty:e.target.value})}/></Field>
        <Field label="成交单价（选填）"><input type="number" min="0" step="0.01" value={manual.unitPrice} onChange={e=>setManual({...manual,unitPrice:e.target.value})}/></Field>
        <Field label="实际销售额（优先于单价）"><input type="number" min="0" step="0.01" value={manual.amount} onChange={e=>setManual({...manual,amount:e.target.value})}/></Field>
        <Field label="投放成本（无投放填0）"><input type="number" min="0" step="0.01" value={manual.adCost} onChange={e=>setManual({...manual,adCost:e.target.value})}/></Field>
        <Field label="币种"><select value={manual.currency} onChange={e=>setManual({...manual,currency:e.target.value})}>{SALES_CURRENCIES.map(c=><option key={c}>{c}</option>)}</select></Field>
        <Field label="平台订单/汇总编号"><input value={form.sourceBatchRef} onChange={e=>setForm({...form,sourceBatchRef:e.target.value})} placeholder="必填且不可重复"/></Field>
      </div>
      <div className="form-actions"><button className="btn primary" disabled={busy||!manual.sku||!manual.qty||!form.sourceBatchRef||!actor.site&&actor.role==="运营"} onClick={addManual}>录入并扣库</button></div>
    </Panel>
    </>}
    <WorkspaceBoundary compact><SalesAdSpend data={data} act={act} busy={busy}/></WorkspaceBoundary>
    <Panel collapsible lazyBody title="查询历史销售明细"><HistoryBrowser kind="sales" actor={actor} refreshToken={data.generatedAt}/></Panel>
    <WorkspaceBoundary compact><SalesImportHistory data={data} act={act} busy={busy}/></WorkspaceBoundary>
    {canImport&&<Panel collapsible lazyBody title="销售经营看板" desc="展开查看趋势、SKU销量排名和广告费用；日常导入优先展示"><SalesDashboard actor={actor} refreshToken={data.generatedAt}/></Panel>}

  </>;
}

function Inventory({data,act,busy,scope,clearScope,onChanged}:{data:Snapshot;act:Act;busy:boolean;scope:Row|null;clearScope:()=>void;onChanged:()=>unknown}) {
  const actor=data.actor;
  const visibleInventory=scope?data.inventory.filter(r=>r.sku===scope.sku&&r.site===scope.site&&(!scope.channel||r.channel===scope.channel)):data.inventory;
  const [adjust,setAdjust]=useState({site:actor.site||SITES[0],channel:actor.channel||"TikTok",sku:"",countedQty:"",reason:""});
  const select=(r:Row)=>setAdjust({site:r.site,channel:r.channel,sku:r.sku,countedQty:String(Math.max(0,Number(r.qty))),reason:""});
  const submitCount=()=>act(actor.role==="管理员"?"inventoryAdjust":"submitInventoryCount",{...adjust,countedQty:Number(adjust.countedQty)},actor.role==="管理员"?"管理员库存修正已写入审计流水":"盘点差异已提交供应链复核");
  const resolve=async(row:Row,resolution:string)=>{const qty=window.prompt(`本次处理数量（最多${row.quarantine_qty}）`,String(row.quarantine_qty));const reason=window.prompt(resolution==="release"?"请输入质检放行依据":"请输入报损原因");if(qty&&reason)await act("resolveInventoryHold",{site:row.site,channel:row.channel,sku:row.sku,qty:Number(qty),resolution,reason},resolution==="release"?"质检放行已记录：退货恢复可售，运输隔离品进入待上架":"隔离库存已报损");};
  const external=data.inventory.some(r=>r.stockSource==="qianyi");
  const canSubmit=!external&&(hasPermission(actor.role,"inventory.count.submit")||hasPermission(actor.role,"inventory.adjust"));
  return <>
    <PageHead title={external?"实物库存与渠道份额":"库存余额与流水"} desc={external?"实物数量来自千易；渠道预留和待关联发货单独展示":"预留是可售账面中的锁定部分；可用等于账面可售减预留；运营盘点差异须经供应链复核"}/>
    {scope&&<div className="notice info">当前定位 · {scope.site} · {scope.channel||"全部渠道"} · <SkuLabel sku={scope.sku}/> {!visibleInventory.length&&"当前工作区未找到这项库存。"} <button className="btn" onClick={clearScope}>显示全部库存</button></div>}
    {external&&<QianyiStockView key={scope?supplyKey(scope):"all"} rows={visibleInventory}/>}
    <WorkspaceBoundary compact><ChannelStockTransfers initialSite={actor.site||scope?.site||""} onChanged={onChanged}/></WorkspaceBoundary>

    {canSubmit&&<Panel context collapsible title={actor.role==="管理员"?"批量导入期初库存 / 盘点修正":"批量导入盘点实数"} desc={actor.role==="管理员"?"按站点、渠道、SKU设置实盘数，直接修正可售库存；同一文件仅可成功导入一次":"只提交当前账号站点渠道的盘点差异，供应链复核后生效"}>
      <TableImport kind="inventory" busy={busy} defaults={{site:actor.site||"",channel:actor.channel||""}} contextKey={actor.id} templateRows={visibleInventory.map(r=>({site:r.site,channel:r.channel,sku:r.sku,name:r.name,countedQty:"",reason:""}))} confirmLabel={actor.role==="管理员"?"确认批量修正库存":"确认批量提交复核"} description="盘点实数是目标可售库存，不是新增数量；0代表清零。请填写调整原因，预留、待上架和隔离数量保持原业务口径。每次最多200行，整批成功或整批撤销。" onApply={async(rows,meta)=>{
        const result=await act("bulkImport",{kind:"inventory",rows,...meta},actor.role==="管理员"?"库存文件已导入":"盘点文件已提交复核");
        if(result)window.alert(`已处理 ${result.imported} 条，${result.skipped} 条与系统数量一致，无需调整。`);
        return Boolean(result);
      }}/>
    </Panel>}
    <Panel title={external?"渠道分配与订单占用":"库存余额"} desc={external?"待关联发货暂占用渠道份额；关联千易出库后自动释放，不再扣减实物":"运输到仓先进入待上架或隔离；退货经质检放行后恢复原渠道可售库存"}>
      <SkuTablePage key={scope?supplyKey(scope):"all"} rows={visibleInventory}>{visible=><div className="table-wrap"><table><thead><tr><th>站点</th><th>渠道</th><th>SKU</th><th>商品</th><th className="num">{external?"分配份额 / 可安排":"账面可售 / 可用"}</th><th className="num">待上架</th><th className="num">已预留</th><th className="num">隔离</th><th>更新时间</th><th></th></tr></thead><tbody>{visibleInventory.length===0?<tr><td colSpan={10}><Empty>暂无库存，请通过到仓单或管理员建立期初库存</Empty></td></tr>:visible.map(r=><tr key={`${r.site}-${r.channel}-${r.sku}`}><td>{r.site}</td><td>{r.channel}</td><td><strong><SkuLabel sku={r.sku}/></strong></td><td>{r.name||"—"}</td><td className="num"><strong>{r.quotaKnown===false?"本次无当前份额":`${fmt(external?r.quotaQty:r.qty)} / ${fmt(Math.max(0,Number(r.qty)-Number(r.reserved_qty||0)))}`}</strong>{external&&(r.quotaKnown===false?<div className="muted" style={{whiteSpace:"nowrap"}}>历史份额 {fmt(r.historicalQuota)}</div>:<><div className="muted" style={{whiteSpace:"nowrap"}}>待关联发货 {fmt(r.pendingOutboundQty)}</div>{Number(r.quotaShortfall)>0&&<div style={{color:"var(--red)",fontWeight:700,whiteSpace:"nowrap"}}>份额不足 {fmt(r.quotaShortfall)}</div>}</>)}</td><td className="num">{fmt(r.pending_shelf_qty)}</td><td className="num">{fmt(r.reserved_qty)}</td><td className="num" style={{color:r.quarantine_qty>0?"var(--amber)":undefined}}>{fmt(r.quarantine_qty)}</td><td>{readableDate(external?r.sourceSeenAt:r.updated_at)}</td><td><div style={{display:"flex",gap:5,flexWrap:"wrap"}}>{canSubmit&&<button className="btn" onClick={()=>select(r)}>盘点</button>}{r.quarantine_qty>0&&hasPermission(actor.role,"inventory.hold.resolve")&&<><button className="btn" onClick={()=>resolve(r,"release")}>质检放行</button><button className="btn danger" onClick={()=>resolve(r,"writeoff")}>报损</button></>}</div></td></tr>)}</tbody></table></div>}</SkuTablePage>
    </Panel>
    {canSubmit&&<Panel context title={actor.role==="管理员"?"管理员库存修正":"提交盘点差异"} desc={actor.role==="管理员"?"用于期初库存或经过核实的例外修正；全程记录审计":"运营只提交实盘数，供应链复核通过后才改变可售库存"}>
      <div className="form-grid">
        <Field label="站点"><select disabled={actor.role==="运营"} value={adjust.site} onChange={e=>setAdjust({...adjust,site:e.target.value})}>{SITES.map(s=><option key={s}>{s}</option>)}</select></Field>
        <Field label="渠道"><select disabled={actor.role==="运营"} value={adjust.channel} onChange={e=>setAdjust({...adjust,channel:e.target.value})}>{CHANNELS.map(s=><option key={s}>{s}</option>)}</select></Field>
        <Field label="SKU"><input value={adjust.sku} onChange={e=>setAdjust({...adjust,sku:e.target.value})}/></Field>
        <Field label="盘点实数"><input type="number" min="0" value={adjust.countedQty} onChange={e=>setAdjust({...adjust,countedQty:e.target.value})}/></Field>
        <Field label="调整原因" span={4}><textarea value={adjust.reason} onChange={e=>setAdjust({...adjust,reason:e.target.value})} placeholder="例如：平台仓盘点差异、退件重新上架、破损报损"/></Field>
      </div>
      <div className="form-actions"><button className="btn primary" disabled={busy||!adjust.sku||adjust.reason.length<4} onClick={submitCount}>{actor.role==="管理员"?"确认修正":"提交复核"}</button></div>
    </Panel>}
    {!external&&hasPermission(actor.role,"inventory.count.approve")&&<WorkspaceBoundary compact><InventoryCountReview rows={data.countRequests} busy={busy} act={act}/></WorkspaceBoundary>}
    <WorkspaceBoundary compact><HistoryBrowser kind="movements" actor={actor} refreshToken={data.generatedAt}/></WorkspaceBoundary>
  </>;
}

function Receipt({data,act,busy}:{data:Snapshot;act:Act;busy:boolean}) {
  return <InboundReceipts data={data} act={act} busy={busy}/>;
}

function ProductionPriority({data}:{data:Snapshot}) {
  const orders=data.productionOrders.filter(order=>order.priority);
  const [all,setAll]=useState(false);
  const labels:Record<string,string>={urgent:"优先催办",soon:"尽快排期",verify:"待核实",normal:"常规跟进"};
  const factory=data.actor.role==="工厂";
  const urgent=orders.filter(o=>o.priority.level==="urgent").length;
  const soon=orders.filter(o=>o.priority.level==="soon").length;
  const verify=orders.filter(o=>o.priority.unverified>0).length;
  return <Panel title="工厂排产提醒" desc="跨月跟踪已下发、尚未完工的订单，按最紧迫的站点 SKU 排序。">
    {orders.length===0?<Empty>当前没有需要跟进排产的工厂单</Empty>:<>
      <p role="status"><strong>{urgent} 张优先催办</strong> · {soon} 张尽快排期 · {verify} 张含待核实资料</p>
      <div className="table-wrap"><table><thead><tr><th>顺序</th><th>生产单</th><th>重点 SKU / 站点</th><th>提醒依据</th></tr></thead><tbody>
        {(all?orders:orders.slice(0,5)).map(order=>{
          const p=order.priority;
          return <tr key={order.id}><td><Pill tone={p.level==="urgent"?"red":p.level==="normal"?"green":"amber"}>{p.rank} · {labels[p.level]}</Pill></td>
            <td><a href={workspaceUrl({page:"fulfillment",entity:order.id})}>{order.series_name} · {order.month}</a><div className="cell-note">{order.id} · {order.status==="in_production"?"生产中":"待工厂排产"}</div></td>
            <td><SkuLabel sku={p.sku}/><div className="cell-note">{[p.site,p.channel].filter(Boolean).join(" · ")||"分配待核实"}</div></td>
            <td>{p.shortage?"预计 "+p.shortage+" 出现缺口":p.reason||(p.level==="verify"?"请供应链核对资料":"按现有排期跟进")}
              {p.stock!=null&&<div className="cell-note">可售 {fmt(p.stock)} 件 · 预测日销 {Number(p.daily.toFixed(2))} 件 · {p.cover==null?"暂无动销":`库存约可售 ${p.cover} 天`}</div>}
              {p.cutoff&&<div className="cell-note">销量截至 {p.cutoff} · 预计生产至到仓 {p.lead} 天{p.overdue?" · 工厂交期已过，请核实":""}</div>}
              {p.unverified>0&&p.level!=="verify"&&<div className="cell-note">另有 {p.unverified} 项需核实</div>}
            </td></tr>;
        })}
      </tbody></table></div>
      {orders.length>5&&<button className="btn" onClick={()=>setAll(!all)}>{all?"收起":"查看全部 "+orders.length+" 张"}</button>}
      {!factory&&<p className="cell-note">采用补货驾驶舱的日销预测，按批次预计到仓日计入在途。预计补到前会缺货的先催，同等紧迫时先跟进较早下发的订单。</p>}
    </>}
  </Panel>;
}

function Monthly({data,act,busy,route,onRefresh}:{data:Snapshot;act:Act;busy:boolean;route:Row;onRefresh:()=>Promise<unknown>}) {
  const submitted=data.monthlyStatus.filter(r=>r.submitted).length;
  const currentPlan=data.approvals.find(r=>r.type==="monthly_plan"&&r.month===data.currentMonth);
  const locked=currentPlan&&["pending","approved"].includes(currentPlan.status);
  const [submitError,setSubmitError]=useState("");
  return <>
    <PageHead title="月度备货计划" desc="提交完整度是进入审批的硬门槛，不允许部分站点计划提前审批">
      {submitted===data.monthlyStatus.length?<Pill tone="green">已全部提交</Pill>:<Pill tone="red">待提交 {data.monthlyStatus.length-submitted} 项</Pill>}
    </PageHead>
    <ProductionPriority data={data}/>
    <ReplenishmentHistory key={[route.view,route.entity,route.month].join("|")} initial={route.view==="plan-history"?{month:route.month,scope:route.entity}:undefined} actor={data.actor as {role:string}} currentMonth={data.currentMonth} refreshToken={data.generatedAt}/>
    <Panel title={`${data.currentMonth} 提交矩阵`}>
      <div className="table-wrap"><table><thead><tr><th>站点</th><th>TikTok</th><th>Shopee</th></tr></thead><tbody>{SITES.map(site=><tr key={site}><td><strong>{site}</strong></td>{REQUIRED_CHANNELS.map(channel=>{const r=data.monthlyStatus.find(x=>x.site===site&&x.channel===channel);return <td key={channel}>{r?.submitted?<Pill tone="green">已提交</Pill>:<Pill tone="red">未提交</Pill>}</td>})}</tr>)}</tbody></table></div>
      <div className="notice info" style={{marginTop:14}}>月度计划由供应链账号送审、管理员审批。{locked?currentPlan.status==="pending"?"本月已送审；需要调整时，请原申请人到审批中心撤回。":"本月已批准，后续调整请提交变更审批。":"五站双渠道全部提交后，由供应链核对需求并送审。"}</div>
      {submitError&&<div className="notice error" role="alert">{submitError}</div>}
      {hasPermission(data.actor.role,"plan.submit")&&!locked&&<PurchasePreparation month={data.currentMonth} planVersion={currentPlan?.version} act={act} busy={busy}/>}
    </Panel>
    <Panel title="各站点提交记录" desc="进入审批后锁定；已批准计划通过变更审批调整">
      <div className="table-wrap"><table><thead><tr><th>月份</th><th>站点/渠道</th><th className="num">SKU数</th><th className="num">备货量</th><th>提交时间</th></tr></thead><tbody>{data.submissions.length===0?<tr><td colSpan={5}><Empty>暂无月度提交记录</Empty></td></tr>:data.submissions.map(r=><tr key={r.id}><td>{r.month}</td><td>{r.site} · {r.channel}</td><td className="num">{r.items.length}</td><td className="num">{fmt(r.total_qty)}</td><td>{String(r.submitted_at).replace("T"," ").slice(0,16)}</td></tr>)}</tbody></table></div>
    </Panel>
    {["管理员","供应链"].includes(data.actor.role)&&<PurchaseQuantityChanges actor={data.actor} month={data.currentMonth} onChanged={async()=>{await onRefresh();}}/>}
    <PlanChanges data={data} act={act} busy={busy}/>
  </>;
}

function Approvals({data,act,busy,goWholesale,goInventory}:{data:Snapshot;act:Act;busy:boolean;goWholesale:()=>void;goInventory:(scope:Row)=>void}) {
  return <>
    <PageHead title="审批中心" desc="供应链送审，管理员独立审批；撤回、驳回和重新送审全程留痕"/>
    {hasPermission(data.actor.role,"wholesale.approve")&&<div className="notice info">印尼线下出库待审批 {data.myTasks.filter(t=>t.title==="审批线下出库").length} 笔。<button className="btn" onClick={goWholesale}>前往线下批发审批</button></div>}
    <MonthlyApprovals data={data} act={act} busy={busy} goInventory={goInventory}/>
  </>;
}

function Fulfillment({data,act,busy,onRefresh,dispatchView,goDispatch}:{goDispatch:()=>void;data:Snapshot;act:Act;busy:boolean;onRefresh:()=>Promise<unknown>;dispatchView:boolean}){
  const revision=JSON.stringify([...data.productionOrders,...data.purchaseOrders].map(o=>[o.id,o.updated_at,o.assigned_supply_user_id]));
  const dispatch=useDispatchWorkspace(data.actor,revision);
  const dispatchCount=dispatch.enabled
    ?dispatch.data&&!dispatch.error?data.productionOrders.filter(o=>!o.historicalClosedAt&&dispatch.index.get(o.id)?.inQueue).length:null
    :data.metrics.readyToShipProductionOrderCount;
  const orders=<ProductionOrders key={dispatchView?"dispatch":"normal"} data={data} act={act} busy={busy} dispatch={dispatch} dispatchView={dispatchView}/>;
  const statusLabel:Record<string,string>={draft:"待供应商确认",supplier_confirmed:"供应商已接单",in_production:"生产中",awaiting_qc:"待质检",ready_to_ship:"可发货",qc_rejected:"质检不通过",awaiting_order:"待采购确认",awaiting_factory:"待工厂接单",pending:"历史待生产",completed:"已完工",completed_with_variance:"差异完工"};
  const confirmPurchase=async(order:Row)=>{const orderRef=window.prompt("供应商订单号");const expectedCompletionDate=window.prompt("预计完工日（YYYY-MM-DD）",localDate());const note=window.prompt("接单说明")||"供应商已确认";if(orderRef&&expectedCompletionDate)await act("confirmPurchaseOrder",{purchaseOrderId:order.id,orderRef,expectedCompletionDate,note},"供应商接单已确认并推送工厂");};
  return <>
    <PageHead title="系列采购与生产" desc="运营需求保留SKU，供应链和工厂按产品系列协同">
      {dispatch.enabled&&!dispatchView&&<button type="button" className="btn primary" disabled={busy} onClick={goDispatch}>待发货订单</button>}
      {!dispatch.enabled&&<Pill tone={data.metrics.readyToShipProductionOrderCount?"red":"green"}>{data.metrics.readyToShipProductionOrderCount?`${data.metrics.readyToShipProductionOrderCount}张生产单待发货`:"生产发货衔接正常"}</Pill>}
    </PageHead>
    <ProductionPriority data={data}/>
    <div className="metrics">
      <div className="metric"><div className="label">系列采购单</div><div className="value">{fmt(data.purchaseOrders.length)}</div><div className="foot">按系列＋供应商合并</div></div>
      <div className="metric"><div className="label">生产执行中</div><div className="value">{fmt(data.metrics.activeProductionOrderCount)}</div><div className="foot">工厂按系列排产</div></div>
      <div className="metric"><div className="label">{dispatch.enabled?"待发货订单":"待发货生产单"}</div><div className="value">{dispatchCount==null?"—":fmt(dispatchCount)}</div><div className="foot">{dispatch.enabled?(data.actor.role==="工厂"?"本厂已批准的发货通知":"按生产单去重，含待审核与待转海运"):"可按SKU拆分发货"}</div></div>
      <div className="metric"><div className="label">运输主批次</div><div className="value">{fmt(data.transportBatches.length)}</div><div className="foot">可跨系列合柜，多目的地分腿</div></div>
    </div>
    {dispatchView&&orders}
    {dispatch.enabled&&<WorkspaceBoundary compact><FactoryDocuments dispatch={dispatch} actor={data.actor} act={act} busy={busy} onRefresh={onRefresh}/></WorkspaceBoundary>}
    {!dispatchView&&data.actor.role==="工厂"&&orders}
    <Panel title="系列采购单" desc="默认只展示系列汇总；SKU明细在生产单中追溯">
      <div className="table-wrap"><table><thead><tr><th>月份</th><th>系列</th><th>供应商</th><th className="num">SKU数</th><th className="num">下单数量</th><th>订单/交期</th><th>状态</th><th></th></tr></thead><tbody>{data.purchaseOrders.length===0?<tr><td colSpan={8}><Empty>管理员批准月度计划后自动生成系列采购单</Empty></td></tr>:data.purchaseOrders.map(order=><tr key={order.id} data-entity-id={order.id} tabIndex={-1}><td>{order.month}</td><td><strong>{order.series_name}</strong><div className="cell-note">{order.id}</div></td><td>{order.supplier_name}</td><td className="num">{fmt(order.visibleSkuCount)}</td><td className="num">{fmt(order.visibleQty)}</td><td>{order.order_ref||"—"}<div className="cell-note">{order.expected_completion_date||"待确认"}</div></td><td><Pill tone={order.status==="draft"?"red":order.status==="qc_rejected"?"red":"green"}>{order.workflow_version===1&&order.status==="supplier_confirmed"?"已批准下发工厂":statusLabel[order.status]||order.status}</Pill></td><td>{["draft","ordered"].includes(order.status)&&hasPermission(data.actor.role,"purchase.confirm")&&<button className="btn primary" disabled={busy} onClick={()=>confirmPurchase(order)}>确认接单</button>}<PurchaseReassign data={data} order={order} act={act} busy={busy}/></td></tr>)}</tbody></table></div>
    </Panel>
    {!dispatchView&&data.actor.role!=="工厂"&&orders}
  </>;
}

function prorateForClient(allocations:Row[],total:number):Row[]{
  const base=allocations.reduce((sum,row)=>sum+Number(row.qty||0),0);if(base<=0||total<=0)return [];
  let used=0;return allocations.map((row,index)=>{const qty=index===allocations.length-1?total-used:Math.floor(total*Number(row.qty||0)/base);used+=qty;return {...row,qty};}).filter(row=>row.qty>0);
}

function TransportControl({data,act,busy,reviewId}:{reviewId?:string;data:Snapshot;act:Act;busy:boolean}){
  const pendingReviews=(data.myTasks||[]).filter(task=>task.kind==="offline_transport").length;
  const [importMode,setImportMode]=useState(reviewId?"review":""),[receivingLeg,setReceivingLeg]=useState(""),[createdId,setCreatedId]=useState(""),[showVoided,setShowVoided]=useState(false);
  const voidedCount=data.transportBatches.flatMap(batch=>batch.legs).filter((leg:Row)=>leg.stage==="voided").length;
  const visibleBatches:Row[]=data.transportBatches.map(batch=>({...batch,voidedQty:batch.legs.filter((leg:Row)=>leg.stage==="voided").reduce((sum:number,leg:Row)=>sum+Number(leg.total_qty||0),0),legs:batch.legs.filter((leg:Row)=>showVoided||leg.stage!=="voided")})).filter(batch=>batch.legs.length);
  useEffect(()=>{
    if(createdId&&!importMode)document.getElementById(`transport-${createdId}`)?.scrollIntoView({block:"start"});
  },[createdId,importMode]);
  const activeLeg=data.transportBatches.flatMap(batch=>batch.legs).find(leg=>leg.id===receivingLeg);
  const ready=data.productionOrders.filter(order=>order.qc_status==="passed"&&order.workflowVersion!==1).flatMap(order=>order.items.filter((item:Row)=>Number(item.remainingToShip)>0).map((item:Row)=>({...item,seriesName:order.series_name,productionOrderId:order.id})));
  const [creating,setCreating]=useState(false),[form,setForm]=useState({batchNo:`TR-${localDate().replaceAll("-","")}-001`,containerNo:"",billNo:"",carrierName:"",note:""}),[selected,setSelected]=useState<Record<string,string>>({}),[allocationDraft,setAllocationDraft]=useState<Record<string,string>>({}),[warehouseDraft,setWarehouseDraft]=useState<Record<string,string>>({});
  const changeShipQty=(item:Row,value:string)=>{const total=Number(value)||0,nextAlloc={...allocationDraft},nextWarehouse={...warehouseDraft};for(const row of prorateForClient(item.allocations||[],total)){const key=`${item.id}|${row.site}|${row.channel}`;nextAlloc[key]=String(row.qty);nextWarehouse[key]=nextWarehouse[key]||data.warehouses.find(warehouse=>Number(warehouse.active)&&warehouse.site===row.site&&warehouse.channel===row.channel)?.id||"";}setSelected({...selected,[item.id]:value});setAllocationDraft(nextAlloc);setWarehouseDraft(nextWarehouse);};
  const create=async()=>{
    const items=ready.filter(item=>Number(selected[item.id])>0).map(item=>{const shippedQty=Number(selected[item.id]);return {productionOrderItemId:item.id,shippedQty,allocations:(item.allocations||[]).map((allocation:Row)=>({...allocation,qty:Number(allocationDraft[`${item.id}|${allocation.site}|${allocation.channel}`]||0),warehouseId:warehouseDraft[`${item.id}|${allocation.site}|${allocation.channel}`]||""})).filter((row:Row)=>row.qty>0)};});
    if(items.some(item=>item.allocations.reduce((sum:number,row:Row)=>sum+Number(row.qty),0)!==item.shippedQty)){alert("每个SKU的目的地分配合计必须等于本批发货量");return;}
    if(items.some(item=>item.allocations.some((row:Row)=>!row.warehouseId))){alert("存在目的地尚未维护启用仓库，请先到主数据页维护");return;}
    const result=await act("createTransportBatch",{...form,items},"跨系列运输主批次已建立，并按目的地拆分运输分腿");if(result){setCreatedId(result.batchId);setCreating(false);setSelected({});setAllocationDraft({});setWarehouseDraft({});}
  };
  return <>
    {hasPermission(data.actor.role,"transport.create")&&<Panel title="创建跨系列运输主批次" desc="同一柜可合并多张已复核装箱单，按订单核销，按目的仓跟踪。已在线下发货可从导入入口补录。" action={!importMode&&<div className="transport-actions"><button className="btn" disabled={busy} onClick={()=>setImportMode("allocation")}>调整站点份额</button><button className="btn primary" disabled={busy} onClick={()=>setImportMode("import")}>一键导入海运</button><button className="btn" disabled={busy} onClick={()=>setImportMode("review")}>{data.actor.role==="管理员"?"补录记录与审核":"我的补录记录"}{pendingReviews>0?`（${pendingReviews} 待审）`:""}</button><button className="btn" onClick={()=>setCreating(!creating)}>{creating?"收起":"手动新建"}</button></div>}>
      {importMode&&<TransportImport key={importMode} role={data.actor.role} initialReview={importMode==="review"} initialReviewId={reviewId} act={act} busy={busy} initialAllocation={importMode==="allocation"} onClose={()=>setImportMode("")} onCreated={id=>{setCreatedId(id);setShowVoided(data.transportBatches.some(b=>b.id===id&&b.legs.every((l:Row)=>l.stage==="voided")));setImportMode("");}}/>}
      {importMode?null:!creating?<div className="notice info">新订单请点上方「待发货订单」。手动新建仅供历史订单使用，当前有 <strong>{ready.length}</strong> 个质检通过且未发完的SKU。建立主批次后仍保留生产单、系列和SKU追溯。</div>:<div className="inline-editor"><div className="form-grid"><Field label="运输主批次号"><input value={form.batchNo} onChange={e=>setForm({...form,batchNo:e.target.value})}/></Field><Field label="柜号"><input value={form.containerNo} onChange={e=>setForm({...form,containerNo:e.target.value})}/></Field><Field label="提单号"><input value={form.billNo} onChange={e=>setForm({...form,billNo:e.target.value})}/></Field><Field label="承运商"><select value={form.carrierName} onChange={e=>setForm({...form,carrierName:e.target.value})}><option value="">请选择</option>{data.businessPartners.filter(row=>row.type==="carrier"&&Number(row.active)).map(row=><option key={row.id}>{row.name}</option>)}</select></Field></div><div className="table-wrap"><table><thead><tr><th>系列</th><th>SKU</th><th className="num">剩余可发</th><th className="num">本批发货</th><th>目的地分配（可手调）/目的仓</th></tr></thead><tbody>{ready.length===0?<tr><td colSpan={5}><Empty>暂无质检通过且待发的SKU</Empty></td></tr>:ready.map(item=><tr key={item.id}><td>{item.seriesName}</td><td><SkuLabel sku={item.sku}/></td><td className="num">{fmt(item.remainingToShip)}</td><td className="num"><input className="qty-input" type="number" min="0" max={item.remainingToShip} value={selected[item.id]||"0"} onChange={e=>changeShipQty(item,e.target.value)}/></td><td>{(item.allocations||[]).map((row:Row)=>{const key=`${item.id}|${row.site}|${row.channel}`;return <div className="destination-allocation" key={key}><span>{row.site} · {row.channel}</span><input className="qty-input" type="number" min="0" value={allocationDraft[key]||"0"} onChange={e=>setAllocationDraft({...allocationDraft,[key]:e.target.value})}/><select value={warehouseDraft[key]||""} onChange={e=>setWarehouseDraft({...warehouseDraft,[key]:e.target.value})}><option value="">目的仓</option>{data.warehouses.filter(warehouse=>Number(warehouse.active)&&warehouse.site===row.site&&warehouse.channel===row.channel).map(warehouse=><option value={warehouse.id} key={warehouse.id}>{warehouse.name}</option>)}</select></div>})}</td></tr>)}</tbody></table></div><div className="notice info">短装或分批发货时，请人工确认每个SKU的目的地分配；系统会校验累计数量不能超过原始运营需求。</div><div className="form-actions"><button className="btn primary" disabled={busy||!form.batchNo||!form.carrierName||!Object.values(selected).some(value=>Number(value)>0)} onClick={create}>生成主批次与目的地分腿</button></div></div>}
    </Panel>}
    <Panel title="运输主批次（默认汇总、异常优先）" desc="主批次可跨系列；每个目的地分腿拥有独立ETD、ETA、到港、清关、派送、到仓和上架状态" action={voidedCount>0?<button className="btn" onClick={()=>setShowVoided(!showVoided)}>{showVoided?"隐藏已关闭旧单":`查看已关闭旧单（${voidedCount}）`}</button>:undefined}>
      {visibleBatches.length===0?<Empty>{voidedCount?"当前没有待处理的运输主批次，已关闭旧单可展开追溯。":"暂无新版运输主批次"}</Empty>:<div className="batch-card-list">
        {visibleBatches.map(batch=><article className={classNames("batch-card",batch.exceptions.length&&"has-warning")} key={batch.id} id={`transport-${batch.id}`} style={{scrollMarginTop:100}}>
          <TransportBatchHeader batch={batch}/>
          {createdId===batch.id&&!batch.offlineShippedDate&&batch.legs.some((leg:Row)=>leg.stage==="booking")&&<TransportCreated batchNo={batch.batch_no}/>}
          <div className="transport-leg-list">{batch.legs.map((leg:Row)=>
            <TransportLegCard key={leg.id} leg={leg} carrier={batch.carrier_name} actor={data.actor} users={data.users} act={act} busy={busy}
              onReceive={()=>setReceivingLeg(leg.id)}
              receipt={activeLeg?.id===leg.id?<TransportReceipt key={leg.id} leg={leg} act={act} busy={busy} close={()=>setReceivingLeg("")}/>:undefined}/>
          )}</div>
        </article>)}
      </div>}
    </Panel>
  </>;
}

function TransportReceipt({leg,act,busy,close}:{leg:Row;act:Act;busy:boolean;close:()=>void}){
  const target=useRef<HTMLDivElement>(null);
  useEffect(()=>{target.current?.scrollIntoView({block:"center",behavior:"smooth"});},[]);
  const [error,setError]=useState("");
  const [form,setForm]=useState({receiptNo:"",proofRef:"",note:"目的地仓签收"});
  const [draft,setDraft]=useState<Record<string,{qty:string;quarantine:string}>>({});
  const items=leg.items.filter((item:Row)=>Number(item.qty)>Number(item.received_qty||0)).map((item:Row)=>({...item,remaining:Number(item.qty)-Number(item.received_qty||0)}));
  // Capture the version the user actually saw when opening the form. New
  // inbound matches can arrive while they are entering a manual receipt.
  const [version]=useState(leg.version);
  const stale=version!==leg.version||leg.stage!=="awaiting_receipt";
  const entered=items.map((item:Row)=>({id:item.id,remaining:item.remaining,receivedQty:Number(draft[item.id]?.qty||0),quarantineQty:Number(draft[item.id]?.quarantine||0)}));
  const invalid=entered.some((row:Row)=>!Number.isSafeInteger(row.receivedQty)||!Number.isSafeInteger(row.quarantineQty)||row.receivedQty<0||row.receivedQty>row.remaining||row.quarantineQty<0||row.quarantineQty>row.receivedQty);
  const submit=async()=>{
    if(stale||invalid)return;
    setError("");
    const result=await act("receiveTransportLeg",{legId:leg.id,version,...form,items:entered.filter((row:Row)=>row.receivedQty>0).map(({id,receivedQty,quarantineQty}:Row)=>({id,receivedQty,quarantineQty}))},"到仓已登记，合格品可先上架，异常品进入隔离",setError);
    if(result)close();
  };
  return <div ref={target} style={{scrollMarginTop:90}}><Panel context title={`到仓登记 · ${leg.leg_no}`} desc={`${leg.site} · ${leg.channel} · ${leg.warehouse_name}`} action={<button type="button" className="btn" disabled={busy} onClick={close}>关闭</button>}>
    {leg.autoInbound&&<p className="notice info">仅补录尚未关联的到仓单。先核对上方入库明细，已入库的货物请勿重复登记。</p>}
    <DocumentReader kind="receipt" busy={busy} hint="按到仓明细逐款识别，批次写入说明。提交前请核对实收、隔离数量和到仓凭证。" onApply={v=>{
      if(!v.sku||!v.qty)throw Error("请核实 SKU 和实收数量");
      const [r]=matchImportItems([{sku:v.sku,qty:Number(v.qty),_row:1}],items);
      if(Number(draft[r.itemId]?.quarantine||0)>Number(v.qty))throw Error("隔离数量超过本次实收，请核实");
      setDraft(prev=>({...prev,[r.itemId]:{qty:v.qty,quarantine:prev[r.itemId]?.quarantine||"0"}}));
      const batch=v.batchNo&&v.sku+" 批次 "+v.batchNo;
      setForm({...form,receiptNo:v.proofRef||form.receiptNo,note:batch&&!form.note.includes(batch)?[form.note,batch].filter(Boolean).join(" · "):form.note});
    }}/>
    <TableImport kind="receipt" busy={busy} contextKey={leg.id} templateRows={items.map((item:Row)=>({itemId:item.id,sku:item.sku,qty:"",quarantineQty:0}))} description="导入当前目的地的实收和隔离数量；同SKU有多条明细时请保留明细编号。导入后核对单号及凭证再提交。" onApply={rows=>{const matched=matchImportItems(rows,items);setDraft(Object.fromEntries(matched.map((row:Row)=>[row.itemId,{qty:String(row.qty),quarantine:String(row.quarantineQty)}])));return true;}}/>
    <div className="form-grid"><Field label="到仓单号"><input value={form.receiptNo} onChange={e=>setForm({...form,receiptNo:e.target.value})}/></Field><Field label="到仓凭证"><input value={form.proofRef} onChange={e=>setForm({...form,proofRef:e.target.value})}/></Field><Field label="说明" span={2}><input value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></Field></div>
    <div className="table-wrap"><table><thead><tr><th>SKU</th><th>剩余可收</th><th>本次实收</th><th>其中隔离 / 破损</th></tr></thead><tbody>{items.map((item:Row)=><tr key={item.id}><td><SkuLabel sku={item.sku}/>{item.orderRef&&<div className="cell-note">{item.orderRef}</div>}</td><td>{item.remaining}</td><td><input aria-label={`${item.sku}实收数量`} type="number" min="0" max={item.remaining} step="1" value={draft[item.id]?.qty||""} onChange={e=>setDraft({...draft,[item.id]:{qty:e.target.value,quarantine:draft[item.id]?.quarantine||"0"}})}/></td><td><input aria-label={`${item.sku}隔离数量`} type="number" min="0" max={draft[item.id]?.qty||0} step="1" value={draft[item.id]?.quarantine||"0"} onChange={e=>setDraft({...draft,[item.id]:{qty:draft[item.id]?.qty||"",quarantine:e.target.value}})}/></td></tr>)}</tbody></table></div>
    {error&&<p className="notice error" role="alert">{error}</p>}
    {stale?<p role="alert" className="notice warn">到仓记录已更新，请关闭后核对最新实收，再补录尚未登记的数量。</p>:
      invalid?<p role="alert" className="notice warn">请填写非负整数。实收不能超过剩余可收数量，隔离不能超过本次实收。</p>:
      <p className="notice info">按仓库凭证分次登记实收。运营可先确认合格品上架，破损品进入隔离。千易接管的库存按同步结果显示。</p>}
    <div className="form-actions"><button className="btn primary" type="button" disabled={busy||stale||invalid||!form.receiptNo.trim()||!form.proofRef.trim()||!entered.some((row:Row)=>row.receivedQty>0)} onClick={submit}>确认本次签收</button></div>
  </Panel></div>;
}

function Batches({data,act,busy,initialId,goDispatch}:{initialId?:string;data:Snapshot;act:Act;busy:boolean;goDispatch:()=>void}) {
  const [filter,setFilter]=useState("all"),[query,setQuery]=useState(""),[expanded,setExpanded]=useState("");
  const [receiving,setReceiving]=useState(""),[receiptNo,setReceiptNo]=useState(""),[proofRef,setProofRef]=useState(""),[receiptDraft,setReceiptDraft]=useState<Record<string,string>>({});
  const advance=async(batch:Row)=>{const evidenceRef=window.prompt("请输入当前节点的业务凭证或单据编号");if(!evidenceRef)return;const estimatedArrivalDate=batch.stage==="channel_allocation"?window.prompt("请输入预计到仓日期（YYYY-MM-DD）",localDate()):"";if(batch.stage==="channel_allocation"&&!estimatedArrivalDate)return;const note=window.prompt("填写推进说明；管理员越级操作必须说明原因")||"按流程推进";await act("advanceShipmentBatch",{batchId:batch.id,evidenceRef,note,estimatedArrivalDate},"海运批次已推进到下一节点");};
  const updateEta=async(batch:Row)=>{const estimatedArrivalDate=window.prompt("更新预计到仓日期（YYYY-MM-DD）",batch.estimated_arrival_date||localDate());if(estimatedArrivalDate)await act("updateShipmentEta",{batchId:batch.id,estimatedArrivalDate},"海运预计到仓日期已更新");};
  const startReceipt=(batch:Row)=>{setExpanded(batch.id);setReceiving(batch.id);setReceiptNo(`RCV-${localDate().replaceAll("-","")}-${String(data.shipmentReceipts.length+1).padStart(3,"0")}`);setProofRef("");setReceiptDraft(Object.fromEntries(batch.items.map((item:Row)=>[item.id,String(Math.max(0,Number(item.shipped_qty)-Number(item.received_qty||0)))])));};
  const submitReceipt=async(batch:Row)=>{const result=await act("receiveShipmentBatch",{batchId:batch.id,receiptNo,proofRef,items:batch.items.map((item:Row)=>({id:item.id,receivedQty:Number(receiptDraft[item.id]||0)})).filter((item:Row)=>item.receivedQty>0)},"批次实收已登记并写入各站点库存");if(result){setReceiving("");setReceiptDraft({});}};
  const confirmShelf=async(item:Row,allocation:Row)=>{const listingRef=window.prompt(`请输入${item.sku}在${allocation.site} · ${allocation.channel}的平台上架凭证`);if(!listingRef)return;const note=window.prompt("请输入上架说明")||"已完成平台上架";await act("confirmShipmentShelf",{batchItemId:item.id,site:allocation.site,channel:allocation.channel,listingRef,note},"该SKU已完成站点上架确认");};
  const canConfirm=(allocation:Row)=>hasPermission(data.actor.role,"shelf.confirm")&&(data.actor.role==="管理员"||(data.actor.role==="运营"&&data.actor.site===allocation.site&&data.actor.channel===allocation.channel));
  const isConfirmed=(item:Row,allocation:Row)=>item.confirmations.some((row:Row)=>row.site===allocation.site&&row.channel===allocation.channel);
  const visible=data.shipmentBatches.filter(batch=>filter==="exceptions"?batch.exceptions.length:filter==="active"?batch.stage!=="on_shelf":filter==="completed"?batch.stage==="on_shelf":true).filter(batch=>!query||`${batch.batch_no} ${batch.series_name} ${batch.items.map((item:Row)=>item.sku).join(" ")}`.toLowerCase().includes(query.toLowerCase()));
  const stepState=(batch:Row,index:number)=>{if(batch.stage==="on_shelf")return "complete";const active=BATCH_STEPS.findIndex(([key])=>key===batch.stage);return index<active?"complete":index===active?"active":"pending";};
  const advanceLegacy=async(batch:Row)=>{const evidenceRef=window.prompt("请输入当前节点凭证");if(!evidenceRef)return;const estimatedArrivalDate=batch.stage==="channel_allocation"?window.prompt("请输入预计到仓日期（YYYY-MM-DD）",localDate()):"";const note=window.prompt("请输入推进说明")||"历史批次按流程推进";await act("advanceBatch",{batchId:batch.id,evidenceRef,note,estimatedArrivalDate},"历史批次已推进");};
  const confirmLegacy=async(batch:Row,allocation:Row)=>{const listingRef=window.prompt(`请输入${allocation.site} · ${allocation.channel}的平台上架凭证`);if(!listingRef)return;const note=window.prompt("请输入上架说明")||"历史批次已完成平台上架";await act("confirmBatchShelf",{batchId:batch.id,site:allocation.site,channel:allocation.channel,listingRef,note},"历史批次已确认上架");};
  const legacyConfirmed=(batch:Row,allocation:Row)=>batch.evidence.some((row:Row)=>row.stage==="on_shelf"&&row.site===allocation.site&&row.channel===allocation.channel);
  return <>
    <PageHead title="海运批次控制塔" desc="默认按批次汇总并将异常置顶；展开后追溯到每个SKU">
      <Pill tone={data.metrics.exceptionBatchCount||data.metrics.transportExceptionCount?"red":"green"}>{data.metrics.exceptionBatchCount||data.metrics.transportExceptionCount?"有运输异常待处理":"批次运行正常"}</Pill>
    </PageHead>
    <div className="metrics">
      <div className="metric"><div className="label">进行中主批次</div><div className="value">{fmt(data.metrics.activeTransportBatchCount)}</div><div className="foot">跨系列、多目的地履约</div></div>
      <div className="metric"><div className="label">目的地异常</div><div className="value" style={{color:data.metrics.transportExceptionCount?"var(--red)":undefined}}>{fmt(data.metrics.transportExceptionCount)}</div><div className="foot">停滞、ETA或隔离库存</div></div>
      <div className="metric"><div className="label">海运至派送</div><div className="value">{fmt(["sea_freight","port_arrived","last_mile_delivery"].reduce((sum,key)=>sum+Number(data.metrics.batchStageCounts?.[key]||0),0))}</div><div className="foot">运输状态实时更新</div></div>
      <div className="metric"><div className="label">待上架</div><div className="value">{fmt(data.metrics.pendingShelfCount)}</div><div className="foot">由各站点运营确认</div></div>
    </div>
    {["管理员","供应链","工厂"].includes(data.actor.role)&&<div className="dispatch-link">
      <div><strong>{data.actor.role==="工厂"?"按通知发货":"工厂待发货订单"}</strong>
        <p>{data.actor.role==="工厂"?"查看已批准的通知，登记实际发货并提交装箱清单。":"在采购生产中提交或审核发货通知，复核装箱清单后再转海运。"}</p>
      </div>
      <button type="button" className="btn primary" disabled={busy} onClick={goDispatch}>待发货订单 <span aria-hidden="true">→</span></button>
    </div>}
    {["管理员","供应链"].includes(data.actor.role)&&<BestWaybillLookup/>}
    <TransportControl reviewId={initialId?.startsWith("ot_")?initialId:undefined} data={data} act={act} busy={busy}/>

    <Panel collapsible title="历史单系列海运批次" desc="旧版本记录继续保留并可完成原流程；新发货请使用上方跨系列运输主批次">
    {data.actor.role==="海运"&&<p className="notice info">历史批次未绑定独立海运负责人，到仓签收仍由供应链登记。上方分配给你的目的地运输分批，可直接登记仓库实收。</p>}
    <div className="batch-toolbar"><div className="segmented"><button className={filter==="all"?"active":""} onClick={()=>setFilter("all")}>全部</button><button className={filter==="exceptions"?"active":""} onClick={()=>setFilter("exceptions")}>异常优先</button><button className={filter==="active"?"active":""} onClick={()=>setFilter("active")}>进行中</button><button className={filter==="completed"?"active":""} onClick={()=>setFilter("completed")}>已上架</button></div><input aria-label="搜索批次或SKU" value={query} onChange={event=>setQuery(event.target.value)} placeholder="搜索批次号、系列或SKU"/></div>
      {visible.length===0?<Empty>{data.shipmentBatches.length?"没有符合筛选条件的批次":"系列生产完工后，由供应链创建第一个多SKU海运批次"}</Empty>:<div className="batch-card-list">{visible.map(batch=><article className={classNames("batch-card","shipment-card",batch.exceptions.some((row:Row)=>row.level==="red")&&"stalled",batch.exceptions.length>0&&"has-warning")} key={batch.id}>
        <header><div><span>{batch.batch_no}</span><h4>{batch.series_name}</h4><p>{fmt(batch.visibleSkuCount)} 个SKU｜{fmt(batch.visibleShippedQty)} 件｜{fmt(batch.destinationCount)} 个目的站点渠道</p></div><div><Pill tone={batch.stage==="on_shelf"?"green":batch.exceptions.some((row:Row)=>row.level==="red")?"red":batch.exceptions.length?"amber":"blue"}>{BATCH_LABEL[batch.stage]||batch.stage}</Pill>{batch.exceptions.length>0&&<small>{batch.exceptions.length} 项异常</small>}</div></header>
        <div className="batch-facts"><span>当前负责人<strong>{batch.stage_owner}</strong></span><span>预计到仓<strong>{batch.estimated_arrival_date||"待填写"}</strong></span><span>到仓进度<strong>{fmt(batch.visibleReceivedQty)} / {fmt(batch.visibleShippedQty)}</strong></span><span>上架进度<strong>{fmt(batch.visibleShelvedQty)} / {fmt(batch.visibleShippedQty)}</strong></span></div>
        {batch.exceptions.length>0&&<div className="exception-strip">{batch.exceptions.map((issue:Row,index:number)=><span className={issue.level} key={`${issue.type}-${index}`}><strong>{issue.type}</strong>{issue.detail}</span>)}</div>}
        <footer><button className="btn" onClick={()=>setExpanded(expanded===batch.id?"":batch.id)}>{expanded===batch.id?"收起SKU追溯":"展开SKU追溯"}</button>{["channel_allocation","sea_freight","port_arrived","last_mile_delivery"].includes(batch.stage)&&<button className="btn primary" disabled={busy||!(data.actor.role===batch.stage_owner||data.actor.role==="管理员")} onClick={()=>advance(batch)}>凭证推进节点</button>}{["sea_freight","port_arrived","last_mile_delivery"].includes(batch.stage)&&hasPermission(data.actor.role,"shipment.eta")&&<button className="btn" disabled={busy} onClick={()=>updateEta(batch)}>更新ETA</button>}{batch.stage==="awaiting_receipt"&&hasPermission(data.actor.role,"inbound.receive")&&receiving!==batch.id&&<button className="btn primary" onClick={()=>startReceipt(batch)}>登记多SKU到仓</button>}</footer>
        {expanded===batch.id&&<div className="batch-detail">
          <div className="batch-timeline">{BATCH_STEPS.map(([key,label],index)=><div className={stepState(batch,index)} key={key}><i>{stepState(batch,index)==="complete"?"✓":index+1}</i><span>{label}</span></div>)}</div>
          <div className="table-wrap"><table className="trace-table"><thead><tr><th>SKU</th><th>商品</th><th className="num">运营需求/下单</th><th className="num">计划生产</th><th className="num">实际完工</th><th className="num">本批发货</th><th className="num">累计到仓</th><th className="num">累计上架</th></tr></thead><tbody>{batch.items.map((item:Row)=><tr key={item.id}><td><strong><SkuLabel sku={item.sku}/></strong></td><td>{item.name||"—"}</td><td className="num">{fmt(item.orderedQty)}</td><td className="num">{fmt(item.plannedQty)}</td><td className="num">{fmt(item.producedQty)}</td><td className="num">{fmt(item.visibleShipped)}</td><td className="num">{fmt(item.visibleReceived)}</td><td className="num">{fmt(item.visibleShelved)}</td></tr>)}</tbody></table></div>
          {receiving===batch.id&&<div className="inline-editor"><TableImport kind="receipt" busy={busy} contextKey={batch.id} templateRows={batch.items.filter((item:Row)=>Number(item.shipped_qty)>Number(item.received_qty||0)).map((item:Row)=>({itemId:item.id,sku:item.sku,qty:"",quarantineQty:0}))} description="下载当前批次明细，填写本次实收数量；本历史流程不支持隔离数量，请保持0。导入后补齐单号和凭证，再确认入库。" onApply={rows=>{if(rows.some(row=>row.quarantineQty>0))throw Error("历史单系列批次不支持隔离数量，请使用对应业务流程处理");const matched=matchImportItems(rows,batch.items.map((item:Row)=>({...item,remaining:Number(item.shipped_qty)-Number(item.received_qty||0)})));setReceiptDraft(Object.fromEntries(matched.map((row:Row)=>[row.itemId,String(row.qty)])));return true;}}/><h5>登记本次到仓</h5><div className="form-grid"><Field label="到仓单号"><input value={receiptNo} onChange={event=>setReceiptNo(event.target.value)}/></Field><Field label="到仓凭证"><input value={proofRef} onChange={event=>setProofRef(event.target.value)} placeholder="提货单、签收单或照片编号"/></Field></div><div className="table-wrap"><table><thead><tr><th>SKU</th><th className="num">发货</th><th className="num">已收</th><th className="num">本次实收</th></tr></thead><tbody>{batch.items.map((item:Row)=><tr key={item.id}><td><SkuLabel sku={item.sku}/> · {item.name}</td><td className="num">{fmt(item.shipped_qty)}</td><td className="num">{fmt(item.received_qty)}</td><td className="num"><input className="qty-input" type="number" min="0" max={Number(item.shipped_qty)-Number(item.received_qty)} value={receiptDraft[item.id]??"0"} onChange={event=>setReceiptDraft({...receiptDraft,[item.id]:event.target.value})}/></td></tr>)}</tbody></table></div><div className="form-actions"><button className="btn" onClick={()=>setReceiving("")}>取消</button><button className="btn primary" disabled={busy||!receiptNo||!proofRef||!Object.values(receiptDraft).some(value=>Number(value)>0)} onClick={()=>submitReceipt(batch)}>确认到仓并入库存</button></div></div>}
          {batch.stage==="shelf_pending"&&<div className="sku-allocation-list"><h5>站点SKU上架确认</h5>{batch.items.flatMap((item:Row)=>item.allocations.map((allocation:Row)=>{const confirmed=isConfirmed(item,allocation);return <div key={`${item.id}-${allocation.site}-${allocation.channel}`}><span><strong><SkuLabel sku={item.sku}/></strong><small>{allocation.site} · {allocation.channel}</small></span><b>{fmt(allocation.qty)} 件</b><Pill tone={confirmed?"green":"red"}>{confirmed?"已上架":"待确认"}</Pill>{!confirmed&&canConfirm(allocation)&&<button className="btn primary" disabled={busy} onClick={()=>confirmShelf(item,allocation)}>确认上架</button>}</div>}))}</div>}
        </div>}
      </article>)}</div>}
    </Panel>
    {data.batches.length>0&&<Panel collapsible title="历史单SKU批次" desc="旧版本产生的批次继续保留并可完成原流程；到仓签收由供应链登记，新计划不再生成此类记录">
      <div className="table-wrap"><table><thead><tr><th>批次</th><th>SKU</th><th className="num">数量</th><th>节点</th><th>负责人</th><th>更新时间</th><th></th></tr></thead><tbody>{data.batches.map(batch=><tr key={batch.id}><td>{batch.id}</td><td><SkuLabel sku={batch.sku}/> · {batch.name}</td><td className="num">{fmt(batch.qty)}</td><td><Pill tone={batch.stalled?"red":"blue"}>{BATCH_LABEL[batch.stage]||batch.stage}</Pill></td><td>{batch.stage_owner}</td><td>{readableDate(batch.updated_at)}</td><td><div style={{display:"flex",gap:5,flexWrap:"wrap"}}>{["supply_confirm","factory_production","channel_allocation","sea_freight","port_arrived","last_mile_delivery"].includes(batch.stage)&&<button className="btn" disabled={busy||!(data.actor.role===batch.stage_owner||data.actor.role==="管理员")} onClick={()=>advanceLegacy(batch)}>继续原流程</button>}{batch.stage==="shelf_pending"&&batch.allocations.filter((allocation:Row)=>canConfirm(allocation)&&!legacyConfirmed(batch,allocation)).map((allocation:Row)=><button className="btn" key={`${allocation.site}-${allocation.channel}`} disabled={busy} onClick={()=>confirmLegacy(batch,allocation)}>{allocation.site}上架</button>)}</div></td></tr>)}</tbody></table></div>
    </Panel>}
  </>;
}

function Audit({data}:{data:Snapshot}) {return <><PageHead title="审计日志" desc=""/><HistoryBrowser kind="audit" actor={data.actor} refreshToken={data.generatedAt}/></>;}

function MasterData({data,act,busy}:{data:Snapshot;act:Act;busy:boolean}){
  const [showProducts,setShowProducts]=useState(false);
  const [partner,setPartner]=useState({type:"supplier",code:"",name:"",contact:"",defaultLeadDays:"21",assignedUserId:"",active:true});
  const [warehouse,setWarehouse]=useState({site:SITES[0],channel:"TikTok",code:"",name:"",capacityQty:"0",active:true});
  const warehouseCode=warehouse.code.trim().toUpperCase();
  const warehouseCodeConflict=warehouseCode?data.warehouses.find(row=>String(row.code).trim().toUpperCase()===warehouseCode):undefined;
  const partnerRole=partner.type==="factory"?"工厂":partner.type==="carrier"?"海运":"供应链";
  const savePartner=async()=>{const result=await act("saveBusinessPartner",{...partner,defaultLeadDays:Number(partner.defaultLeadDays)},"合作方主数据已保存");if(result)setPartner({...partner,code:"",name:"",contact:"",assignedUserId:""});};
  const saveWarehouse=async()=>{if(warehouseCodeConflict)return;const result=await act("saveWarehouse",{...warehouse,code:warehouseCode,capacityQty:Number(warehouse.capacityQty)},"仓库主数据已保存");if(result)setWarehouse({...warehouse,code:"",name:""});};
  return <>
    <PageHead title="供应链主数据" desc="先绑定供应商、工厂账号、承运商账号和目的仓，再允许生成采购、生产与发运单"/>
    <button className="btn" onClick={()=>setShowProducts(!showProducts)}>{showProducts?"收起商品资料":"商品资料与SKU匹配"}</button>
    {showProducts&&<WorkspaceBoundary compact><ProductInformation/></WorkspaceBoundary>}
    <div className="grid-2 master-create-grid">
      <Panel collapsible title="新增合作方" desc="工厂和承运商必须绑定具体责任账号">
        <div className="form-grid"><Field label="类型"><select value={partner.type} onChange={e=>setPartner({...partner,type:e.target.value,assignedUserId:""})}><option value="supplier">供应商</option><option value="factory">工厂</option><option value="carrier">承运商</option></select></Field><Field label="编码"><input value={partner.code} onChange={e=>setPartner({...partner,code:e.target.value})}/></Field><Field label="名称"><input value={partner.name} onChange={e=>setPartner({...partner,name:e.target.value})}/></Field><Field label="默认交期（天）"><input type="number" min="0" value={partner.defaultLeadDays} onChange={e=>setPartner({...partner,defaultLeadDays:e.target.value})}/></Field><Field label="联系方式" span={2}><input value={partner.contact} onChange={e=>setPartner({...partner,contact:e.target.value})}/></Field><Field label={`绑定${partnerRole}账号`} span={2}><select value={partner.assignedUserId} onChange={e=>setPartner({...partner,assignedUserId:e.target.value})}><option value="">{partner.type==="supplier"?"可不绑定":"请选择负责人"}</option>{data.users.filter(user=>user.role===partnerRole&&Number(user.active)).map(user=><option value={user.id} key={user.id}>{user.name} · {user.email}</option>)}</select></Field></div><div className="form-actions"><button className="btn primary" disabled={busy||!partner.code||!partner.name||(partner.type!=="supplier"&&!partner.assignedUserId)} onClick={savePartner}>保存合作方</button></div>
      </Panel>
      <Panel collapsible title="新增目的仓" desc="编码全局唯一；同一站点渠道只能启用一个目的仓">
        <div className="form-grid warehouse-form-grid">
          <Field label="站点"><select aria-label="目的仓站点" value={warehouse.site} onChange={e=>setWarehouse({...warehouse,site:e.target.value})}>{SITES.map(site=><option key={site}>{site}</option>)}</select></Field>
          <Field label="渠道"><select aria-label="目的仓渠道" value={warehouse.channel} onChange={e=>setWarehouse({...warehouse,channel:e.target.value})}>{CHANNELS.map(channel=><option key={channel}>{channel}</option>)}</select></Field>
          <Field label="仓库编码"><input aria-label="仓库编码" aria-invalid={Boolean(warehouseCodeConflict)} aria-describedby={warehouseCodeConflict?"warehouse-code-help warehouse-code-error":"warehouse-code-help"} maxLength={50} placeholder="例如 VN001" value={warehouse.code} onChange={e=>setWarehouse({...warehouse,code:e.target.value})}/></Field>
          <Field label="容量（件，0为不限）"><input aria-label="目的仓容量" type="number" min="0" value={warehouse.capacityQty} onChange={e=>setWarehouse({...warehouse,capacityQty:e.target.value})}/></Field>
          <Field label="仓库名称" span={2}><input aria-label="仓库名称" maxLength={120} value={warehouse.name} onChange={e=>setWarehouse({...warehouse,name:e.target.value})}/></Field>
        </div>
        <p id="warehouse-code-help" className="cell-note">不同国家、渠道及已停用的仓库也不能共用编码。建议使用国家前缀，例如越南 VN001。</p>
        {warehouseCodeConflict&&<div className="notice error" role="alert" id="warehouse-code-error">仓库编码 {warehouseCode} 已被 {warehouseCodeConflict.site} · {warehouseCodeConflict.channel} 的「{warehouseCodeConflict.name}」使用，请更换未使用的编码。</div>}
        <div className="form-actions"><button className="btn primary" disabled={busy||!warehouseCode||!warehouse.name.trim()||Boolean(warehouseCodeConflict)} onClick={saveWarehouse}>保存目的仓</button></div>
      </Panel>
    </div>
    <Panel title="合作方清单"><div className="table-wrap"><table><thead><tr><th>类型</th><th>编码</th><th>名称</th><th>默认交期</th><th>绑定账号</th><th>状态</th></tr></thead><tbody>{data.businessPartners.length===0?<tr><td colSpan={6}><Empty>请先创建合作方主数据</Empty></td></tr>:data.businessPartners.map(row=><tr key={row.id}><td>{row.type==="supplier"?"供应商":row.type==="factory"?"工厂":"承运商"}</td><td>{row.code}</td><td><strong>{row.name}</strong><div className="cell-note">{row.contact}</div></td><td>{row.default_lead_days}天</td><td>{data.users.find(user=>user.id===row.assigned_user_id)?.name||"—"}</td><td><Pill tone={Number(row.active)?"green":"red"}>{Number(row.active)?"启用":"停用"}</Pill></td></tr>)}</tbody></table></div></Panel>
    <Panel title="目的仓清单"><div className="table-wrap"><table><thead><tr><th>站点/渠道</th><th>编码</th><th>仓库</th><th className="num">容量</th><th>状态</th></tr></thead><tbody>{data.warehouses.length===0?<tr><td colSpan={5}><Empty>请维护各站点渠道目的仓</Empty></td></tr>:data.warehouses.map(row=><tr key={row.id}><td>{row.site} · {row.channel}</td><td>{row.code}</td><td>{row.name}</td><td className="num">{Number(row.capacity_qty)>0?fmt(row.capacity_qty):"不限"}</td><td><Pill tone={Number(row.active)?"green":"red"}>{Number(row.active)?"启用":"停用"}</Pill></td></tr>)}</tbody></table></div></Panel>
  </>;
}

const ROLE_TEST_ORDER=["管理员","销售","运营","供应链","工厂","海运","运营主管","新品开发","财务","达人BD"];
const ROLE_BOUNDARY:Record<string,string>={
  达人BD:"仅管理分配店铺的达人商务、合作提案与关系维护，不能审批本人合作或确认财务款项",
  销售:"仅印尼本人客户和批发订单；申请出库、查询发货、回款和开票，不能自审或确认收款",
  管理员:"全局查看、配置、审批和必要越级处理；销售仍由运营导入，越级推进必须填写原因",
  运营:"仅本人绑定的站点＋渠道：销售导入、盘点差异提交、月度需求和上架确认",
  供应链:"主数据、系列汇总、供应商接单、生产质检、跨系列发运、到仓与盘点复核",
  工厂:"仅处理分配给本账号的生产单：接单、进度、完工和新品打板",
  海运:"仅处理分配给本账号的目的地运输分腿：海运、到港、清关、派送、ETA及仓库签收；上架由站点运营确认",
  运营主管:"运营调研统筹、新品测试关口和样品运营确认，不代替站点运营上架",
  新品开发:"候选款提交及样品开发确认",
  财务:"新品成本、售价、毛利和盈亏平衡测算",
};

function PermissionTest({data}:{data:Snapshot}) {
  const [selectedUserId,setSelectedUserId]=useState(data.users[0]?.id||"");
  const selected=data.users.find(user=>user.id===selectedUserId)||data.users[0];
  const selectedRole=String(selected?.role||"");
  const selectedPermissions=permissionsForRole(selectedRole);
  const selectedDomains=dataDomainsForRole(selectedRole);
  const selectedNav=navigationForRole(selectedRole);
  const navLabels=Object.fromEntries(navItems.map(([key,label])=>[key,label]));
  const active=Boolean(selected)&&Number(selected.active)===1;
  const scopeReady=selectedRole!=="运营"||Boolean(selected?.site&&selected?.channel);
  const recognized=isKnownRole(selectedRole);
  const checks=[
    {label:"账号处于启用状态",pass:active},
    {label:"岗位已进入服务端权限白名单",pass:recognized},
    {label:selectedRole==="运营"?"已绑定唯一站点和渠道":"该岗位不需要站点渠道绑定",pass:scopeReady},
    {label:"菜单已按岗位隔离",pass:recognized&&selectedNav.length>0},
    {label:"写入动作由服务端再次校验",pass:recognized},
  ];
  const userReady=(user:Row)=>Number(user.active)===1&&isKnownRole(String(user.role))&&(user.role!=="运营"||Boolean(user.site&&user.channel));
  return <>
    <PageHead title="账号权限测试" desc="管理员可逐个用户核对菜单、业务动作和站点范围；检查过程不会修改业务数据">
      <Pill tone={data.users.every(userReady)?"green":"amber"}>{data.users.filter(userReady).length}/{data.users.length} 个账号配置通过</Pill>
    </PageHead>
    <div className="metrics">
      <div className="metric"><div className="label">系统账号</div><div className="value">{fmt(data.users.length)}</div><div className="foot">管理员创建或成员首次登录后进入列表</div></div>
      <div className="metric"><div className="label">启用账号</div><div className="value">{fmt(data.users.filter(user=>Number(user.active)===1).length)}</div><div className="foot">停用账号无法进入系统</div></div>
      <div className="metric"><div className="label">运营范围完整</div><div className="value">{data.users.filter(user=>user.role==="运营"&&user.site&&user.channel).length}/{data.users.filter(user=>user.role==="运营").length}</div><div className="foot">运营必须绑定站点＋渠道</div></div>
      <div className="metric"><div className="label">权限岗位</div><div className="value">{ROLE_TEST_ORDER.length}</div><div className="foot">所有写入动作采用岗位白名单</div></div>
    </div>
    <div className="grid-2 permission-test-grid">
      <Panel title="逐用户配置检查">
        {selected?<>
          <Field label="选择用户"><select value={selected.id} onChange={event=>setSelectedUserId(event.target.value)}>{data.users.map(user=><option key={user.id} value={user.id}>{user.name} · {user.role}</option>)}</select></Field>
          <div className="permission-user-card"><div><strong>{selected.name}</strong><span>{selected.email}</span></div><Pill tone={userReady(selected)?"green":"red"}>{userReady(selected)?"配置通过":"需要处理"}</Pill><p>{ROLE_BOUNDARY[selectedRole]||"尚未配置岗位权限"}</p><small>{selectedRole==="运营"?`操作范围：${selected.site||"未绑定站点"} · ${selected.channel||"未绑定渠道"}`:"操作范围：按岗位负责节点"}</small></div>
          <div className="permission-checks">{checks.map(check=><div className={check.pass?"pass":"fail"} key={check.label}><i>{check.pass?"✓":"!"}</i><span>{check.label}</span></div>)}</div>
        </>:<Empty>暂无成员账号，请到“用户管理”中确认账号开通方式</Empty>}
      </Panel>
      <Panel title="该用户可见与可操作范围" desc="页面可见不等于可写，写入仍以右侧动作清单为准">
        {selected?<>
          <h5 className="permission-subtitle">可见模块</h5><div className="permission-chips">{selectedNav.map(key=><span key={key}>{key==="sales"?(selectedRole==="运营"?"每日销售导入":"销售看板"):(navLabels[key]||key)}</span>)}</div>
          <h5 className="permission-subtitle">可读取数据域</h5><div className="permission-chips">{selectedDomains.map(key=><span key={key}>{(DATA_DOMAIN_LABELS as Readonly<Record<string,string>>)[key]||key}</span>)}</div>
          <h5 className="permission-subtitle">允许写入动作</h5><div className="permission-action-list">{selectedPermissions.length?selectedPermissions.map(key=><div key={key}><i>✓</i><span>{permissionLabel(key)}</span></div>):<Empty>该岗位没有写入权限</Empty>}</div>
        </>:<Empty>请选择用户</Empty>}
      </Panel>
    </div>
    <Panel title="岗位权限矩阵" desc="管理员为最高管理权限；各岗位只能写入自己的业务节点">
      <div className="table-wrap"><table className="permission-table"><thead><tr><th>岗位</th><th>数据范围</th><th>允许写入动作</th><th>禁止越权示例</th></tr></thead><tbody>{ROLE_TEST_ORDER.map(role=><tr key={role}><td><strong>{role}</strong></td><td>{ROLE_BOUNDARY[role]}</td><td><div className="permission-inline-actions">{permissionsForRole(role).map(key=><span key={key}>{permissionLabel(key)}</span>)}</div></td><td>{role==="管理员"?"不直接导入销售；运输越级需留原因":role==="运营"?"不能跨站点、跨渠道操作":role==="供应链"?"不能登记工厂完工或推进海运":role==="工厂"?"不能创建批次、收货或上架":role==="海运"?"不能收货入库或确认上架":"不能处理其他岗位节点"}</td></tr>)}</tbody></table></div>
    </Panel>
    <Panel title="到仓上架自动闭环" desc="“自动上架”不是独立账号角色，而是系统闭环规则">
      <div className="plan-visibility"><div className="done"><span>1</span><strong>供应链登记到仓</strong><small>按批次、SKU和站点渠道写入实际收货数量。</small></div><div className="active"><span>2</span><strong>运营确认上架</strong><small>仅负责该站点与渠道的运营可以提交上架凭证。</small></div><div className="active"><span>3</span><strong>系统逐项校验</strong><small>检查批次内所有SKU、站点和渠道是否全部确认。</small></div><div className="done"><span>4</span><strong>自动完成批次</strong><small>全部通过后状态自动切换为“已上架”，无需人工关闭。</small></div></div>
    </Panel>
  </>;
}
