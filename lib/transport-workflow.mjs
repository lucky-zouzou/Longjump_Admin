import {hasPermission} from './permissions.mjs';
export const transportSteps=[['booking','订舱交接'],['sea_freight','海运运输'],['port_arrived','已到港'],['customs_clearance','清关中'],['last_mile_delivery','派送中'],['awaiting_receipt','待仓库签收'],['shelf_pending','待运营上架'],['on_shelf','已完成']];
export const transportReceiptOwner=leg=>leg.assigned_user_id?'海运':'供应链';
const actions={
  booking:{label:'登记开船并交接海运',owner:'供应链',hint:'填写开船日期（ETD）、预计到仓日期（ETA）及交接凭证。确认后由承运商对应的海运账号跟进。',permission:'transport.advance.supply'},
  sea_freight:{label:'登记已到港',owner:'海运',hint:'货物实际到港后，填写到港通知或物流凭证与说明，进入已到港节点。',permission:'transport.advance.sea'},
  port_arrived:{label:'登记转入清关',owner:'海运',hint:'填写实际到港日期、港口及清关交接凭证，进入清关中。',permission:'transport.advance.sea'},
  customs_clearance:{label:'登记清关完成并派送',owner:'海运',hint:'清关放行后，填写放行或派送凭证，进入目的地派送。',permission:'transport.advance.sea'},
  last_mile_delivery:{label:'登记交仓，准备核对签收',owner:'海运',hint:'交付目的仓后填写交仓凭证。由本批海运负责人按仓库签收凭证登记实收与破损数量，供应链可协助核对。',permission:'transport.advance.sea'},
  awaiting_receipt:{label:'登记到仓数量',owner:'海运',hint:'本批海运负责人或供应链按实际签收分批登记，填写到仓单号、凭证及隔离数量。合格品可分批上架，隔离品交供应链处理。',permission:'transport.receive'},
  shelf_pending:{label:'确认上架',owner:'运营',hint:'对应站点运营核对平台已上架数量与凭证。千易已接管的库存以同步结果为准。隔离品须由供应链处理，不能直接上架。',permission:'transport.shelf'},
};
// The snapshot contains only destinations visible to this user. Evidence links
// explain the quantities already in the ledger and must never be added again.
export function transportBatchProgress(legs){
  const active=legs.filter(leg=>leg.stage!=='voided');
  if(!active.length)return null;
  const sum=field=>active.reduce((n,leg)=>n+Number(leg[field]),0);
  const total=sum('total_qty'),received=sum('receivedQty'),pending=sum('pendingShelfQty'),shelved=sum('sellableQty'),held=sum('quarantineQty');
  const remaining=total-received;
  const valid=total>0&&[total,received,remaining,shelved,pending,held].every(n=>Number.isSafeInteger(n)&&n>=0)&&shelved+pending+held<=received;
  // Do not show 100% while the last items are still on their way.
  const percent=!valid?null:!remaining?'100%':received>0&&received*1000<total?'<0.1%':Math.min(99.9,Math.round(received*1000/total)/10)+'%';
  const repair=active.some(leg=>leg.shelfRepair);
  const complete=valid&&!repair&&active.every(leg=>leg.stage==='on_shelf'&&!leg.inboundIssues?.length);
  const label=!valid?'数量待核对':repair?'上架状态待核':complete?'已完成':remaining===0?(pending?'已到仓 · 待上架':held?'已到仓 · 待质检':'已到仓'):
    received?'部分到仓':active.every(leg=>leg.stage==='booking')?'待订舱交接':active.some(leg=>leg.stage==='awaiting_receipt')?'待到仓核对':'运输中';
  const skuCount=new Set(active.flatMap(leg=>(leg.items||[]).map(item=>item.sku))).size;
  return {total,received,remaining,pending,shelved,held,percent,complete,label,skuCount};
}

function inShelfScope(leg,actor){
  return actor.role!=='运营'||actor.site===leg.site&&actor.channel===leg.channel;
}

export function canConfirmTransportShelf(leg,actor){
  return ['awaiting_receipt','shelf_pending'].includes(leg.stage)
    &&hasPermission(actor.role,'transport.shelf')&&inShelfScope(leg,actor)
    &&(leg.items||[]).some(item=>!item.shelfBlocked&&Number(item.pending_shelf_qty)>0);
}

export function transportGuidance(leg,actor,users=[]){
  if(leg.stage==='voided'&&(leg.evidence||JSON.parse(leg.evidence_json||'[]')).some(e=>e.kind==='unshipped_cancel'))return {index:-1,label:'已取消 · 未发货',owner:'—',hint:'可发数量已释放，原单保留供追溯。',allowed:false,canEta:false};
  if(leg.stage==='voided')return {index:-1,label:'已关闭 · 历史到仓已另录',owner:'—',hint:'旧海运单已停止流转，不再计入在途；库存以关联的历史到仓记录为准。原单与发货记录保留供追溯。',allowed:false,canEta:false};
  if(leg.shelfRepair)return {index:transportSteps.findIndex(([key])=>key===leg.stage),label:'上架状态待核',owner:'供应链',hint:'请供应链核对已登记的上架凭证并恢复状态，无需重复上架。',allowed:false,canEta:false};
  if(leg.stage==='shelf_pending'&&(leg.stage_owner==='供应链'||Number(leg.pendingShelfQty)===0)){
    const held=Number(leg.quarantineQty)>0||(leg.items||[]).some(i=>Number(i.quarantine_qty)>0);
    const review=(leg.items||[]).some(i=>i.writeoffRequest);
    return {index:transportSteps.findIndex(([key])=>key===leg.stage),label:held?(review?'复核报损':'处理隔离件'):'核对上架状态',owner:review?'管理员':'供应链',hint:held?'放行后转运营上架，报损由管理员复核。':'核对已登记的上架凭证，无需重复上架。',allowed:false,canEta:false};
  }
  const config=actions[leg.stage],index=transportSteps.findIndex(([key])=>key===leg.stage);
  if(!config)return {index,label:leg.stage==='on_shelf'?'已完成':'未知节点',owner:'—',hint:leg.stage==='on_shelf'?'到仓及上架流程已完成，可展开查看SKU与节点记录。':'当前状态无法识别，请刷新后联系管理员核对。',allowed:false,canEta:false};
  const assigned=actor.role==='管理员'||actor.role==='海运'&&!!leg.assigned_user_id&&actor.id===leg.assigned_user_id;
  const ownScope=inShelfScope(leg,actor);
  const allowed=hasPermission(actor.role,config.permission)&&(actor.role!=='海运'||assigned)&&ownScope;
  const responsible=users.find(u=>u.id===leg.assigned_user_id)||(actor.id===leg.assigned_user_id?actor:null);
  const ownerRole=leg.stage==='awaiting_receipt'?transportReceiptOwner(leg):config.owner;
  const owner=ownerRole==='海运'?`${responsible?.name||'承运商对应海运账号'}${!leg.assigned_user_id?'（尚未绑定，请管理员核对承运商）':''}`:ownerRole==='运营'?`${leg.site} · ${leg.channel} 运营`:ownerRole;
  return {...config,index,owner,allowed,canEta:index>=0&&index<=4&&hasPermission(actor.role,'transport.eta')&&assigned};
}
