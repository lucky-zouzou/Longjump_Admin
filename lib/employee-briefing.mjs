// Read-only, request-local projections. No messages, edits or LLM calls.
import {navigationForActor} from './permissions.mjs';
import {operatorWorkspaceActor} from './operator-workspace.mjs';
import {clock as workplaceClock} from './workplace-common.mjs';
import {financeClock} from './finance-periods.mjs';
import {readSalesDashboard} from './sales-dashboard.mjs';
import {readOperatingFinance} from './operating-finance.mjs';
import {metrics,costKeys,fieldLabels} from './operating-finance-model.mjs';
import {readExpenses} from './finance-workbench.mjs';
import {readTreasury} from './treasury.mjs';
import {financeFeedCounts} from './finance-feeds.mjs';
import {loadForecast} from './forecast.ts';
import {productionTracking} from './production-workflow.mjs';
import {readWholesale} from './wholesale.mjs';
import {customerProfiles} from './wholesale-customer-profiles.mjs';
import {duplicateReturnRows} from './wholesale-return-proof.mjs';
import {readMarketingSamples} from './marketing-samples.mjs';
import {readCreators} from './creators.mjs';
import {shiftDay,localDay} from './promotion-model.mjs';

const labels={
  margin:'店铺增收降利', spend:'广告消耗异常', stock:'断货与补货', delay:'工厂交期风险',
  collection:'店铺归集待到账', expense:'费用凭证待核', feeds:'自动对账待核',
  outbound:'出库待关联', returns:'退货防重', follow:'客户跟进', repeat:'复购候选',
  delivery:'寄样后待交付', partner:'达人再合作候选',
};
const roles={
  '老板':['margin','collection','delay','stock','feeds'],
  '运营':['spend','stock'],
  '供应链':['delay','stock','outbound','returns'],
  '财务':['collection','expense','feeds'],
  '仓库':['outbound','returns'],
  '销售':['follow','repeat'],
  '达人BD':['delivery','partner'],
};
const patterns={
  margin:/增收.{0,6}降利|(?:销售|收入|业绩).{0,8}(?:增|涨|升|高).{0,10}利润.{0,6}(?:降|跌|少|低|下滑)|利润.{0,4}(?:降|下滑).{0,10}(?:收入|销售).{0,6}(?:增|涨|升)/,
  spend:/广告.{0,8}(?:异常|过高|偏高|烧钱|超支)|异常.{0,6}广告/,
  stock:/(?:哪些|哪几|什么).{0,12}(?:补货|断货|缺货)|断货风险|断货与补货/,
  delay:/(?:工厂|订单|生产|排产|交期).{0,10}(?:延[期误]|逾期|超期|风险)|延期.{0,6}订单/,
  collection:/(?:店铺|归集|提现|开时).{0,10}(?:未|没|待|还没).{0,4}到账/,
  expense:/费用.{0,10}(?:缺|待核|没.{0,3}(?:凭证|依据))|缺.{0,5}(?:凭证|依据).{0,8}费用/,
  feeds:/自动对账|对账待核|待核对账/,
  outbound:/出库.{0,7}(?:未|没|待).{0,4}(?:关联|匹配)|未关联.{0,5}出库/,
  returns:/退货.{0,5}(?:重复|防重)|重复.{0,6}退货/,
  follow:/客户.{0,5}(?:跟进|回访)|(?:跟进|回访).{0,5}客户/,
  repeat:/复购(?:客户|候选)|客户.{0,7}复购/,
  delivery:/寄样.{0,10}(?:未|没|待|超期|逾期).{0,3}(?:交付|交稿|发布)|达人.{0,8}(?:未|待)交付/,
  partner:/达人.{0,12}(?:复合作|再合作|再次合作|二次合作|续约)|(?:再次|二次)合作.{0,8}达人/,
};
function roleFor(actor){
  if(actor.role==='管理员')return '老板';
  if(actor.role==='运营主管')return '运营';
  if(actor.role==='海运'&&actor.executionCapabilities?.includes('dispatch'))return '仓库';
  if(Object.hasOwn(roles,actor.role)&&!['老板','仓库'].includes(actor.role))return actor.role;
  return null;
}
function allowed(actor){
  const role=roleFor(actor);
  if(!role)return [];
  if(role==='老板')return Object.keys(labels);
  if(actor.role==='财务'&&actor.financeMode==='scoped')return ['expense'];
  return roles[role];
}
export function briefingEntry(actor){
  const role=roleFor(actor);
  if(!role)return null;
  const topics=roles[role].filter(t=>allowed(actor).includes(t));
  return {title:role+'经营简报',preview:topics.map(t=>labels[t]).join(' · ')};
}
const groups=Object.keys(roles);
export const validBriefingContext=c=>Array.isArray(c)&&c.length>0&&c.length<=Object.keys(labels).length&&c.every(t=>typeof t==='string'&&Object.hasOwn(labels,t))&&new Set(c).size===c.length;
const source=(page,params={})=>'/?'+new URLSearchParams({page,...params});
const item=(title,reason,owner,status,next,url)=>({title,reason,owner,status,next,url});
const result=(basis,rows,empty='当前可见记录中没有符合条件的事项。',note='')=>({basis,rows,empty,note});
const count=n=>n.toLocaleString('zh-CN',{maximumFractionDigits:2});
const cny=n=>'¥'+count(n/100);
const monthEnd=(day,n)=>new Date(Date.UTC(+day.slice(0,4),+day.slice(5,7)-n,0)).toISOString().slice(0,10);

async function shopMargin({db,actor,day}){
  const [current,previous]=await Promise.all([1,2].map(n=>readOperatingFinance(db,actor,{month:monthEnd(day,n).slice(0,7)})));
  const basis='店铺经营核算 · '+current.month+' 对比 '+previous.month+' · 财务核定';
  const previousById=new Map(previous.rows.map(r=>[r.id,r]));
  const usable=r=>r?.closingBasis?.ready&&!r.actualStale&&r.expectedDays>0&&!r.missingDates?.length&&!metrics(r.actual).missing;
  let compared=0;
  const rows=[];
  for(const r of current.rows){
    const before=previousById.get(r.id);
    if(!usable(r)||!usable(before)||r.site!==before.site||r.channel!==before.channel)continue;
    compared++;
    const now=metrics(r.actual),prior=metrics(before.actual);
    if(now.revenue<=prior.revenue||now.profit>=prior.profit)continue;
    const increase=costKeys.map(k=>[k,now[k]-prior[k]]).sort((a,b)=>b[1]-a[1])[0];
    rows.push(item(r.name,'收入增加 '+cny(now.revenue-prior.revenue)+'，贡献利润下降 '+cny(prior.profit-now.profit)+'。成本增幅最大项为'+fieldLabels[increase[0]]+'，增加 '+cny(increase[1])+'。',
      r.followup?.owner||r.owners.join('、')||'店铺运营（待分派）',r.followup?.reviewDate?'复核日期 '+r.followup.reviewDate:'两期核定已齐',
      '核对两期费用和结算依据',source('operating-finance',{month:current.month,to:current.to,shopId:r.id})));
  }
  return result(basis,rows,compared?'可比店铺中未发现增收降利。':'缺少连续两个月的同店完整核定数据，暂不能比较。',
    '本期 '+current.rows.length+' 家，可比 '+compared+' 家。未核定、范围不一致或缺记录的店铺不参与比较。');
}

async function adSpend({db,actor}){
  const report=await readSalesDashboard(db,actor,{range:'last7'});
  const basis='销售日报 · 最近 7 个完整日 · '+(report.filters.site?report.filters.site+' '+report.filters.channel:'可见站点');
  const rows=[];
  const link=source('sales',{view:'dashboard'});
  for(const r of report.quality.repeatedCosts)rows.push(item(r.site+' '+r.channel+' · '+r.date,
    '同日有至少 3 款 SKU 填报相同广告金额 '+count(r.adCost)+' '+r.currency+'，需排除重复填入渠道总额。','负责运营','疑似重复','核对日报与投放账单',link));
  // Only use direct SKU amounts. A channel-level bill must not be allocated by sales.
  for(const r of report.roiRanking){
    if(!r.adCost||r.adCost<0||r.costMissing||r.revenueMissing||r.revenue==null||r.currency==='UNKNOWN'||r.adCost<=r.revenue)continue;
    rows.push(item(r.sku+' · '+r.currency,'已报 SKU 广告费 '+count(r.adCost)+'，高于同币种已报销售额 '+count(r.revenue)+'。','负责运营','需核实归因','核对 SKU 原始填报',link));
  }
  return result(basis,rows,report.roiRanking.some(r=>r.adCost!=null)?'已报范围内没有触发上述检查。':'没有可核对的 SKU 消耗，不能据此判断投放正常。',
    '仅筛查重复金额和已报广告费高于销售额的情况。缺报、归因不清的金额不分摊，不据此判断利润。');
}

async function inventory({db,actor}){
  if(actor.role==='运营'&&(!actor.site||!actor.channel))throw new Error('scope');
  const {suggestions}=await loadForecast(db,actor);
  const rows=suggestions.filter(r=>r.quotaKnown!==false&&r.qty!=null&&['critical','warning'].includes(r.alertLevel))
    .map(r=>item(r.site+' '+r.channel+' · '+r.sku,r.alertReason+(r.suggestedQty>0?'，测算建议 '+count(r.suggestedQty)+' 件。':'。'),
      '运营核对份额，供应链复核',r.alertLabel,'查看备货测算',source('suggestions',{search:r.sku})));
  const missing=suggestions.filter(r=>r.quotaKnown===false||r.qty==null||r.alertLevel==='data').length;
  return result('补货建议 · '+(actor.role==='运营'?actor.site+' '+actor.channel:'当前可见渠道'),rows,suggestions.length>missing?'已可测算范围内未触发补货预警。':'暂无可测算的库存记录。',
    '另有 '+missing+' 条份额或测算资料待核。渠道份额不代表千易实物总量。');
}

async function factory({db,day}){
  const raw=await db.prepare(`SELECT o.id,o.month,o.series_name,o.factory_name,o.status,o.promised_completion_date,
    o.total_planned_qty,o.total_produced_qty,o.updated_at,u.name owner
    FROM series_production_orders o LEFT JOIN users u ON u.id=o.assigned_user_id
    LEFT JOIN historical_execution_closures h ON h.order_id=o.id
    WHERE h.order_id IS NULL AND o.status NOT IN ('completed','completed_with_variance','ready_from_stock')
    AND o.promised_completion_date<>'' AND o.promised_completion_date<=? ORDER BY o.promised_completion_date`).bind(shiftDay(day,3)).all();
  if(!raw.success)throw new Error('production');
  const owners=new Map(raw.results.map(r=>[r.id,r.owner]));
  const rows=productionTracking(raw.results,[],[],[],day).sort((a,b)=>a.promisedDate.localeCompare(b.promisedDate))
    .map(r=>item(r.factoryName+' · '+r.seriesName,'承诺 '+r.promisedDate+' 完工，已生产 '+count(r.producedQty)+' / '+count(r.plannedQty)+' 件。',
      owners.get(r.id)||r.factoryName+'（工厂）',r.stageLabel+' · '+(r.overdueDays?'逾期 '+r.overdueDays+' 天':'3 天内到期'),
      '核实工厂交期',source('production-tracking',{month:r.month,entity:r.id,search:r.seriesName})));
  return result('生产订单 · 已逾期及未来 3 天到期',rows,'有承诺完工日的未完工订单中，暂无临期或逾期记录。');
}

async function collections({db,actor}){
  const {withdrawals}=await readTreasury(db,actor);
  const rows=withdrawals.filter(r=>['open','receipt_pending'].includes(r.status)&&(r.unreportedMinor>0||r.reportedMinor>0))
    .map(r=>item((r.data.shopName||'归属待核')+' · '+r.reference,
      '尚未报告到账 '+count(r.unreportedMinor/100)+' '+r.currency+'，已报待核 '+count(r.reportedMinor/100)+' '+r.currency+'。',
      r.unreportedMinor>0?r.owner||'资金执行岗':'财务',r.unreportedMinor>0?'待报告到账':'已报待核',
      '核对原单和到账凭据',source('execution-finance',{treasuryStage:'collection',entity:r.id})));
  return result('店铺资金 · 所有未完成归集',rows,'当前有效申请中没有待报告或待核实的到账记录。','已报告的资金只需复核，勿重复登记。');
}

async function expenses({db,actor,month}){
  // Only the active page contains proof metadata. Use the same authorization on every
  // page, and reject mixed versions if someone approves or pays during the read.
  const version=async()=>[await workplaceClock(db),await financeClock(db)].join('/');
  const start=await version(),rows=[];
  let pages=1;
  for(let page=1;page<=pages;page++){
    const data=await readExpenses(db,actor,{month,category:'expenses',page});
    pages=data.pagination.pages;
    for(const r of data.requests){
      if(!['approved','complete'].includes(r.status))continue;
      const missing=r.links.some(l=>!l.reversed&&!r.proofs.some(p=>p.id===l.proofId));
      if(!missing&&!(r.unpaidMinor>0&&!r.proofs.length))continue;
      rows.push(item(r.data.unit.name+' · '+r.business_date,
        missing?'付款关联的凭证未找到，请复核原始支付记录。':'已审批且未付清，系统尚未附银行凭证。付款前请先核实实际支付情况。',
        '财务 · 申请人 '+r.name,r.unpaidMinor>0?'待付款核对':'已登记付款','核对费用申请',source('finance-workbench',{view:'expenses',entity:r.id})));
    }
  }
  if(await version()!==start)throw new Error('changed');
  return result('授权费用 · '+month+' 及未完成单据',rows,'所查范围暂未发现付款凭证缺口。','仅检查系统内银行凭证关联，未付款不代表违规。');
}

async function feeds({db,actor}){
  const counts=await financeFeedCounts(db,actor);
  if(!counts)throw new Error('scope');
  const rows=[];
  for(const [feed,title] of Object.entries({bank:'银行流水',ksher:'开时到账',ads:'广告消耗'})){
    if(!Number.isSafeInteger(counts[feed]))throw new Error('unavailable');
    if(counts[feed]>0)rows.push(item(title,'全期间有 '+count(counts[feed])+' 条待核记录。','总部财务','待核','查看待核明细',source('finance-workbench',{financeTab:'feeds',feed})));
  }
  return result('财务自动对账 · 已接入记录 · 全期间',rows,'已接入记录中暂未发现未处理条目。','未接入的外部账单不在统计内。');
}

const orderLink=o=>source('wholesale',{view:'orders',entity:o.id});
async function outbound({db,actor,wholesale,samples}){
  const scope=actor.role==='海运'?'印尼批发':'印尼批发与寄样';
  const [w,m]=await Promise.all([wholesale(),actor.role==='海运'?null:samples()]);
  // Restrict source IDs to those already authorized by the two independent ledgers.
  const shipments=new Map();
  for(const [kind,ledger] of [['wholesale',w],['sample',m]]){
    if(!ledger)continue;
    for(const o of ledger.orders)for(const s of o.shipments)if(!s.transfer){
      const staff=ledger.users||ledger.staff;
      shipments.set(kind+':'+s.id,{o,s,owner:staff.find(u=>u.id===(o.warehouse_user_id||o.supply_user_id))?.name,
        url:kind==='wholesale'?orderLink(o):source('marketing-samples',{entity:o.id})});
    }
  }
  const q=await db.prepare(`SELECT d.value key,m.state,
      (SELECT json_group_array(r.sku) FROM qianyi_outbound_reviews r
       WHERE r.shipment_key=d.value AND r.site='印尼') reviewed
    FROM json_each(?) d LEFT JOIN qianyi_outbound_matches m ON m.shipment_key=d.value
    WHERE coalesce(m.state,'')<>'matched'`).bind(JSON.stringify([...shipments.keys()])).all();
  if(!q.success)throw new Error('outbound');
  const rows=[];
  let reviews=0;
  for(const r of q.results){
    const {o,s,url,owner}=shipments.get(r.key);
    const reviewed=new Set(JSON.parse(r.reviewed));
    const reviewedAll=s.items.length&&s.items.every(i=>reviewed.has(i.sku||o.items.find(x=>x.id===i.order_item_id)?.sku));
    if(reviewedAll&&r.state!=='changed'){reviews++;continue;}
    const reason=r.state==='changed'?'已关联的出库依据发生变化。':reviewed.size?'部分 SKU 已复核，仍有明细未关联。':'系统还没有保存对应的千易出库匹配记录。';
    rows.push(item(s.shipment_no+' · '+s.business_date,o.order_no+'，'+reason,
      owner||'仓库执行岗',r.state==='changed'||reviewed.size?'需复核':'未找到自动关联','核对仓库、出库单号和 SKU，勿重复扣减',url));
  }
  return result(scope+' · 千易出库关联记录',rows,'当前可见出库中未找到新增待关联记录。',
    '排除仓外直转。'+(reviews?reviews+' 单已有人工复核痕迹，需在千易核对页确认是否完整。':'')+'同步延迟时请先查流水。');
}

async function returns({wholesale}){
  const {orders}=await wholesale();
  const rows=[];
  for(const o of orders){
    const collisions=duplicateReturnRows(o.returns);
    if(collisions.size)rows.push(item(o.order_no,'同一原单明细存在相同退货凭证号和行号，涉及 '+collisions.size+' 行。',
      o.supply_name||'供应链','疑似重复','核实原单退货记录，不重复入库',orderLink(o)));
  }
  return result('印尼批发 · 可见订单退货记录',rows,'可比对的退货凭证中未发现同单同行重复。','缺少凭证号或原单明细的退货不能自动判重。');
}

async function clients({wholesale,local},topic){
  const w=await wholesale();
  const {rows:profiles}=customerProfiles(w.customers.filter(c=>c.active),w.orders,w.finance);
  const rows=[];
  for(const p of profiles){
    const c=p.customer;
    const own=w.orders.filter(o=>o.customer_id===c.id);
    const debts=own.filter(o=>o.due_date&&o.due_date<local&&o.financial.receivable>0);
    const overdue=debts.sort((a,b)=>a.due_date.localeCompare(b.due_date))[0];
    const owner=c.owner_name||'责任销售（待分派）';
    if(topic==='follow'){
      if(overdue)rows.push(item(c.name,'订单 '+overdue.order_no+' 约定 '+overdue.due_date+'，账面应收仍有 '+count(overdue.financial.receivable)+' IDR。',
        owner,'到期未核销','先核对到账，再跟进回款',orderLink(overdue)));
      else if(!own.length)rows.push(item(c.name,'当前可见记录中尚无订单。',owner,'待了解需求','查看客户档案，确认跟进进度',source('wholesale',{view:'customers',entity:c.id})));
    }else if(p.purchases>=2&&p.lastSale&&p.receivable===0&&!overdue){
      const latest=own.filter(o=>o.financial.netSoldQty>0).find(o=>(o.sale_type==='consignment'?o.consignmentSales:o.shipments).some(s=>s.business_date===p.lastSale));
      rows.push(item(c.name,'有 '+p.purchases+' 笔仍有净销量的订单，最近成交 '+p.lastSale+'。',owner,'历史多次成交',
        '核实近期需求后回访',latest?orderLink(latest):source('wholesale',{view:'customers'})));
    }
  }
  if(topic==='follow')rows.sort((a,b)=>Number(b.status==='到期未核销')-Number(a.status==='到期未核销'));
  return result('印尼批发 · 当前服务归属 · 截至 '+local,rows,topic==='follow'?'没有找到逾期未核销或尚无订单的在用客户。':'尚无符合条件的复购候选。',
    topic==='follow'?'系统未记录回访时，需先确认是否已线下联系。':'按已发生的净成交筛选，排除全退和应收未清客户。仅供人工回访。');
}

async function talents({creators,at,samples},topic){
  const work=await creators();
  const sent=topic==='delivery'?new Set((await samples()).orders.filter(o=>o.shipments.length&&!['rejected','cancelled'].includes(o.status)).map(o=>o.round_id)):null;
  const profiles=new Map(work.profiles.map(p=>[p.id,p]));
  const rows=[],seen=new Set();
  for(const r of work.rounds){
    const p=profiles.get(r.creator_id);
    if(!p||r.terms?.sampleOnly)continue;
    const owner=work.users.find(u=>u.id===p.bd_id)?.name||'达人商务（待分派）';
    const url=source('creators',{entity:'round:'+r.id});
    const accepted=work.contents.filter(c=>c.round_id===r.id&&c.status==='accepted').length;
    if(sent){
      if(!sent.has(r.id)||!['approved','executing'].includes(r.status))continue;
      const due=Date.parse(r.effective_due_at);
      rows.push(item(p.name+' · '+r.round_no,'寄样已发出，合作轮次未完成。已验收 '+accepted+' 条'+(Number.isFinite(due)?'，到期日 '+localDay(new Date(due),p.site):'，待确认交期')+'。',
        owner,due<Date.parse(at)?'逾期待跟进':'履约中','核对签收和内容交付',url));
    }else if(!seen.has(p.id)){
      // Evaluate the most recent non-cancelled engagement, never an old win under an open round.
      if(r.status==='cancelled')continue;
      seen.add(p.id);
      if(r.status!=='completed'||!accepted||p.state==='paused'||p.tier==='paused')continue;
      rows.push(item(p.name+' · '+r.round_no,'最近有效合作已完成，有 '+accepted+' 条内容通过验收。',owner,'可复盘','查看轮次和效果后评估再合作',url));
    }
  }
  rows.sort((a,b)=>Number(b.status==='逾期待跟进')-Number(a.status==='逾期待跟进'));
  return result('达人工作台 · 授权合作轮次',rows,sent?'没有查到已寄样且未完成的内容合作。':'没有找到最近完成且有验收内容的候选。',sent?'不含仅寄样合作和未实际出库的轮次。':'内容交付不代表盈利。需复盘实际产出和成本后再决定。');
}

const readers={margin:shopMargin,spend:adSpend,stock:inventory,delay:factory,collection:collections,expense:expenses,
  feeds,outbound,returns,follow:clients,repeat:clients,delivery:talents,partner:talents};
const pages={margin:'operating-finance',spend:'sales',stock:'suggestions',delay:'production-tracking',collection:'execution-finance',
  expense:'finance-workbench',feeds:'finance-workbench',outbound:'wholesale',returns:'wholesale',follow:'wholesale',repeat:'wholesale',
  delivery:'creators',partner:'creators'};
function subjects(q,prior,role){
  const text=q.replace(/[\s，。！？、,.!?]/g,'');
  const direct=Object.keys(labels).filter(t=>text.includes(labels[t])||patterns[t].test(text));
  if(direct.length)return direct;
  if(role!=='销售'&&/销售简报/.test(text)&&!/线下销售简报/.test(text))return null;
  if(/简报|早报/.test(text)){
    const group=groups.find(g=>text.includes(g))||(/达人|商务/.test(text)?'达人BD':'');
    return group?roles[group]:[];
  }
  if(validBriefingContext(prior)&&/^(?:那|请问|再|这些|这几项|这件事)?(?:谁(?:来)?(?:负责|跟进)|责任人|找谁|接下来|下一步|进度|为啥|为什么|原因|依据|怎么看|数据来源|来源|原单|刷新|展开|查看明细|怎么处理|怎么办)(?:是|在哪|是什么|是谁|呢|怎么做|怎么办|怎么处理|一下|怎么样|有哪些|如何|吗)*$/.test(text))return prior;
  return null;
}
export async function answerBriefing(db,actor,question,at,prior,mode='auto'){
  const selected=subjects(question,prior,actor.role);
  if(!selected)return null;
  if(mode==='public')return {intent:'unknown',source:'public-unavailable',guide:null,notice:'',
    answer:'这项简报需要内部台账。请切换到「内部业务与操作」后再查询，本次问题未发给外部服务。'};
  const reply={intent:'briefing',source:'ledger',guide:null,notice:''};
  actor=await operatorWorkspaceActor(db,actor);
  if(actor.role==='运营'){
    const sites=['印尼','马来西亚','泰国','越南','菲律宾'].filter(s=>question.includes(s));
    const channels=['TikTok','Shopee'].filter(s=>(s==='TikTok'?/tiktok|抖音|\btk\b/i:/shopee|虾皮/i).test(question));
    if(sites.some(s=>s!==actor.site)||channels.some(c=>c!==actor.channel)){
      return {...reply,answer:'当前工作区为 '+actor.site+' '+actor.channel+'。请先切换到对应的授权工作区后再查询。'};
    }
  }
  const nav=navigationForActor(actor);
  const available=allowed(actor).filter(t=>nav.includes(pages[t]));
  const topics=(selected.length?selected:(roles[roleFor(actor)]||[])).filter(t=>available.includes(t));
  if(!topics.length)return {...reply,answer:'当前岗位没有这项简报的台账权限。请在已授权的工作区查看。'};
  const now=new Date(at),day=new Date(+now+8*3600000).toISOString().slice(0,10),local=localDay(now,'印尼');
  const month=day.slice(0,7);
  const cache={};
  const context={db,actor,day,local,month,at,
    wholesale:()=>cache.wholesale??=readWholesale(db,actor,local.slice(0,7)),
    samples:()=>cache.samples??=readMarketingSamples(db,actor),
    creators:()=>cache.creators??=readCreators(db,actor)};
  const sections=await Promise.all(topics.map(async topic=>{
    const title=labels[topic];
    const url=source(pages[topic],topic==='feeds'?{financeTab:'feeds'}:{});
    try{
      const {basis,rows,empty,note}=await readers[topic](context,topic);
      return {topic,title,basis,note,total:rows.length,empty:rows.length?'':empty,items:rows.slice(0,topics.length>1?3:40),url};
    }catch(e){
      // Never surface backend errors or claim a failed source has zero exceptions.
      return {topic,title,basis:'读取未完成',total:null,items:[],url,
        empty:e?.status===403?'当前授权不足，未读取明细。':'这份台账暂时无法读取，请刷新或查看来源。'};
    }
  }));
  const focus=selected===prior&&(/谁|责任人/.test(question)?'owner':/下一步|处理|接下来|怎么办/.test(question)?'next':/原因|为什么|依据|为啥/.test(question)?'reason':/进度/.test(question)?'status':'');
  const summary=sections.map(s=>s.title+(s.total===null?'待读取':s.total?' '+s.total+' 项':' · '+s.empty)+
    (focus&&s.items.length?'\n'+s.items.map(r=>r.title+' · '+r[focus]).join('\n'):''));
  const questions=topics.length>1?[...topics.map(t=>'查看'+labels[t]),'刷新一下']:['刷新一下','我的经营简报'];
  const restricted=selected.length>topics.length;
  if(roleFor(actor)==='老板'&&!selected.length)questions.push('运营简报','财务简报','仓库简报','线下销售简报','达人简报');
  return {...reply,answer:summary.join('\n'),notice:restricted?'仅列出当前账号有权查看的主题。':'',
    briefingContext:topics,briefing:{sections,at,focus:focus||''},questions};
}
