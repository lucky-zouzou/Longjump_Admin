import {navigationForActor,hasPermission} from './permissions.mjs';
import {workplaceSection} from './role-workplace.mjs';

// Navigation reorganizes existing routes. The server remains the authority for
// data scopes and actions, including account-specific finance/HR grants.
export const WORKSPACE_AREAS=Object.freeze([
 {id:'work',label:'我的工作',icon:'overview'},
 {id:'insights',label:'经营罗盘',icon:'sales'},
 {id:'orders',label:'订单与客户',icon:'wholesale'},
 {id:'marketing',label:'营销与达人',icon:'creators'},
 {id:'supply',label:'采购与生产',icon:'fulfillment'},
 {id:'stock',label:'库存与物流',icon:'inventory'},
 {id:'finance',label:'财务中心',icon:'cost-profit'},
 {id:'system',label:'系统管理',icon:'master'},
]);
const entry=(area,page,label,view='',aliases='',secondary=false)=>({id:`${page}:${view}`,area,page,label,view,aliases,secondary});
export function workspaceNavigation(actor,tasks=[],access={}){
 const finance=['管理员','财务'].includes(actor.role),ops=['运营','运营主管'].includes(actor.role),supply=actor.role==='供应链';
 const entries=[
  entry('finance','closure-center','闭环工作台','','待核 负责人 复查 平台申诉 返款'),
  entry('stock','warehouse-ledger','仓库与退货','','货权 实体仓 批次 质检 回库'),
  entry(finance?'finance':'insights','operating-finance','店铺经营核算','','经营预估 财务核定 双账 成本 毛利 差异'),
  entry('work','overview','工作总览','','总览 待办 经营协同总览'),
  entry('work','business-actions','行动与复查','','每日经营行动单'),
  entry('work','agent-pilot','经营巡检','','单店 Agent 试运行 达人履约'),
  entry('work','reviews','周月复盘','','周报与月度复盘'),
  entry('work','attendance','每日打卡','mine','飞书 签到 签退'),
  entry('work','attendance','请假申请','leave','飞书'),
  ...(['管理员','运营主管'].includes(actor.role)||tasks.some(t=>t.tab==='attendance')||access.attendanceManagement?[entry('work','attendance','出勤管理','management','出勤记录与审批 历史本地请假')]:[]),
  ...(!finance?[entry('work','finance-workbench','费用申请','expenses','费用申请与进度 费用与付款')]:[]),
  ...(ops?[entry('insights','sales-targets','我的业绩','compass','我的数据罗盘 业绩差距')]:[]),
  ...(actor.role==='销售'?[entry('insights','wholesale','我的业绩','dashboard','我的数据罗盘 业绩差距')]:[]),
  entry('insights','sales','销售趋势','dashboard','销售看板 销售数据'),
  entry('insights','sales-targets','目标与贡献','','月度任务与贡献'),
  entry('insights','sales',hasPermission(actor.role,'sales.import')?'销售填报':'销售记录','','每日销售导入 销售填报'),
  ...(!finance&&!supply?[entry('insights','cost-profit','商品成本','products','商品成本与动销 成本利润透明')]:[]),
  ...(!finance?[entry('insights','cost-profit','成本与结算','evidence','批次成本与结算证据 成本利润透明')]:[]),
  entry('insights','sales','导入记录','imports','销售导入历史 删除错误销售',true),
  entry('orders','domestic-distribution','国内订单','','国内线下分销'),
  entry('orders','wholesale','印尼订单','','印尼线下销售 印尼批发'),
  entry('orders','distribution','分销客户','','分销管理'),
  entry('marketing','creators','达人合作','','达人与直播 BD'),
  entry('marketing','marketing-samples','寄样管理','','印尼 BD 寄样 MCN 申请样品'),
  entry('marketing','content-center','内容中心','','TikTok 内容中心 拍摄 剪辑'),
  ...(actor.role==='运营'?[entry('marketing','finance-workbench','广告申请','advertising','广告预算')]:[]),
  ...(ops?[entry('marketing','finance-workbench','广告趋势','advertising-trend','广告趋势分析')]:[]),
  entry('supply','suggestions','补货建议','','补货驾驶舱'),
  entry('supply','monthly','需求计划','','月度计划'),
  entry('supply','approval','计划审批','','审批中心'),
  entry('supply','fulfillment','采购生产','','系列采购生产 发货通知 装箱清单 待发货订单'),
  entry('supply','production-tracking','备货全链路','','生产动态 生产进度 备货 审批 排产 发运 耗时 责任人'),
  entry('supply','new-products','新品开发','','新品孵化'),
  entry('stock','inventory','库存与调拨','','库存流水'),
  entry('stock','factory-stock','工厂现货','','工厂成品仓'),
  entry('stock','batches','海运发货','','海运批次'),
  entry('stock','quality-incidents','品质与售后','','品质与交付异常 售后反馈'),
  entry('stock','promotions','动销与优惠','','零销量与优惠'),
  entry('stock','clearance','清仓管理','','月度清仓'),
  entry('stock','receipt','历史到仓补录','','历史到仓 历史补仓',true),
  entry('finance','finance-sales','销售汇总','','公司销售看板'),
  ...(finance?[entry('finance','finance-workbench','费用与付款','expenses','财务工作台 审批与费用'),entry('finance','cost-profit','资金与库存','finance','资金与库存价值 平台结算 回款 关账 财务台账'),entry('finance','cost-profit','成本与结算','evidence','批次成本与结算证据 成本利润透明'),entry('finance','cost-profit','商品成本','products','商品成本与动销')]:[]),
  ...(['管理员','财务','运营主管'].includes(actor.role)||access.advertisingApprovals?[entry(['管理员','财务','运营主管'].includes(actor.role)?'finance':'work','finance-workbench','广告审批','advertising-approvals','审批与费用')]:[]),
  entry('finance','execution-finance','资金采购执行','','资金与采购执行 店铺提现 非包采购 广告充值'),
  entry('system','master','基础资料','','主数据'),
  ...(['管理员','财务','供应链'].includes(actor.role)?[entry('system','cost-profit','商品资料','information','成本利润透明')]:[]),
  entry('system','users','账号与权限','','用户管理'),
  entry('system','connections','连接与授权','','API 接口'),
  entry('system','audit','审计日志','','操作记录',true),
  entry('system','permissions','权限检查','','权限测试',true),
 ];
 const allowed=new Set(navigationForActor(actor));
 return WORKSPACE_AREAS.map(area=>({...area,entries:entries.filter(e=>e.area===area.id&&allowed.has(e.page))})).filter(area=>area.entries.length);
}
export function resolveWorkspace(areas,actor,route){
 const page=route.page==='after-sales'?'quality-incidents':route.page;
 let view=workplaceSection(actor,page,route.view||'');
 if(page==='attendance'&&view==='approvals')view='management';
 if(page==='cost-profit'){
  const fallback=actor.role==='供应链'?'information':'products';
  if(!['finance','evidence','information','products'].includes(view)||view==='finance'&&!['管理员','财务'].includes(actor.role)||view==='information'&&!['管理员','财务','供应链'].includes(actor.role)||view==='products'&&actor.role==='供应链')view=fallback;
 }
 const entries=areas.flatMap(a=>a.entries);
 const selected=entries.find(e=>e.page===page&&e.view===view)||entries.find(e=>e.page===page&&!e.view)||entries.find(e=>e.page===page);
 return {area:areas.find(a=>a.id===selected?.area)||areas[0],entry:selected};
}
export function searchWorkspaceEntries(areas,query){
 const words=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
 return areas.flatMap(area=>area.entries.filter(e=>words.every(word=>`${area.label} ${e.label} ${e.aliases} ${e.page} ${e.view}`.toLowerCase().includes(word))).map(e=>({...e,areaLabel:area.label})));
}
export function mobileWorkspaces(areas,role,activeId){
 const priorities={财务:['work','finance','insights','orders'],供应链:['work','supply','stock','orders'],工厂:['work','supply','stock','orders'],海运:['work','stock','finance','orders'],运营:['work','insights','marketing','stock'],运营主管:['work','insights','marketing','finance'],销售:['work','orders','insights','stock'],达人BD:['work','marketing','supply'],拍摄剪辑:['work','marketing']}[role]||['work','insights','orders','finance'];
 const ordered=[...new Set([...priorities,...areas.map(a=>a.id)])].map(id=>areas.find(a=>a.id===id)).filter(Boolean);
 const visible=ordered.slice(0,4),active=areas.find(a=>a.id===activeId);
 if(active&&!visible.some(a=>a.id===activeId))visible[visible.length-1]=active;
 return visible;
}
export function workspaceTaskCounts(areas,actor,tasks){
 const counts=Object.fromEntries(areas.map(a=>[a.id,0])),seen=new Set();
 for(const task of tasks){
  const key=task.id||task.key||JSON.stringify(task);
  if(seen.has(key))continue;seen.add(key);
  const {area,entry}=resolveWorkspace(areas,actor,{page:task.tab,view:task.view||''});
  if(area&&entry)counts[area.id]++;
 }
 return counts;
}
