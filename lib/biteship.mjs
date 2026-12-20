import {executionActor,isDispatchCoordinator} from './execution-access.mjs';
import {financeMode} from './finance-scope.mjs';
import {guardStatement,atomicBatch,assertWritable} from './atomic.mjs';
import {canWholesale,canReadWholesaleOrder,indonesiaDate,settlement} from './wholesale.mjs';
import {wholesaleScope,currentReleaseGuard,validateModernDispatch,isModernOrder} from './wholesale-workflow.mjs';

export class BiteshipError extends Error {
  constructor(message,status=400){super(message);this.status=status}
}
export function fail(message,status=400){throw new BiteshipError(message,status)}
export const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
export async function rows(db,sql,...args){
  const r=await db.prepare(sql).bind(...args).all();
  if(!r.success||!Array.isArray(r.results))fail('物流台账读取失败，请重试',503);
  return r.results;
}
export async function authorize(db,actor){
  const a=await executionActor(db,actor);
  if(!canWholesale(a)||a.financeMode==='scoped'||await financeMode(db,a)==='scoped')fail('无权查看印尼线下物流',403);
  return a;
}
const bookingActor=(a,o)=>a.id===o.warehouse_user_id&&(a.role==='供应链'||isDispatchCoordinator(a));
const canReturn=(a,o)=>a.role==='管理员'||(isModernOrder(o)?bookingActor(a,o):a.role==='供应链'&&a.id===o.supply_user_id);
const customer=o=>JSON.parse(o.customer_json);
export async function orderFor(db,a,id){
  if(!id||typeof id!=='string')fail('请选择批发原单');
  const o=await first(db,"SELECT o.*,w.warehouse,w.packed_at FROM wholesale_orders o LEFT JOIN wholesale_workflows w ON w.order_id=o.id WHERE o.id=? AND o.site='印尼' AND o.currency='IDR'",id);
  if(!o||!canReadWholesaleOrder(a,o))fail('未找到本人负责的印尼订单',403);
  return o;
}
async function loadItems(db,o){
  return rows(db,`SELECT i.id,i.sku,i.qty,i.unit_price,i.shipped_qty,i.returned_qty,
    i.qty-i.shipped_qty-COALESCE(t.remaining,0) warehouse,COALESCE(t.remaining,0) transfer,
    i.shipped_qty-i.returned_qty AS back,b.location,t.return_id
    FROM wholesale_order_items i LEFT JOIN wholesale_transfer_progress t ON t.item_id=i.id
    LEFT JOIN wholesale_offsite_balance b ON b.return_id=t.return_id WHERE i.order_id=? ORDER BY i.id`,o.id);
}
export const blocked=b=>!b.registered&&!['cancelled','rejected','denied'].includes(b.status);
function summary(b){
  return {reference:b.reference,id:b.provider_id,environment:b.environment,orderId:b.order_id,no:b.order_no,
    month:b.business_date.slice(0,7),route:b.route,status:b.status,trackingId:b.tracking_id,
    waybill:b.waybill,courier:b.courier,service:b.service,estimate:b.estimate_idr,cost:b.price_idr,items:JSON.parse(b.items_json),
    pickup:b.pickup,location:b.location,created:b.created_at,updated:b.checked_at,registered:!!b.registered,
    blocked:blocked(b),closed:['cancelled','rejected'].includes(b.order_status),
    receipt:!!b.receipt,employee:b.employee,priceChanged:b.price_idr!=null&&b.price_idr!==b.estimate_idr};
}
export async function readLogistics(db,actor,filter,settings){
  const a=await authorize(db,actor);
  const scope=wholesaleScope(a);
  const {month=indonesiaDate().slice(0,7),orderId='',q=''}=filter;
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||typeof q!=='string'||q.length>100)fail('请检查月份或检索内容');
  const params=[...scope.args,month,q.trim(),q.trim()];
  const orders=orderId?[]:await rows(db,`SELECT o.id,o.order_no AS no,o.business_date AS day,o.status,json_extract(o.customer_json,'$.name') AS name
   FROM wholesale_orders o WHERE ${scope.sql} AND substr(o.business_date,1,7)=?
   AND o.status NOT IN ('cancelled','rejected') AND (instr(lower(o.order_no),lower(?)) OR instr(lower(json_extract(o.customer_json,'$.name')),lower(?)))
   ORDER BY o.created_at DESC LIMIT 101`,...params);
  let order=null;
  if(orderId){
    const o=await orderFor(db,a,orderId),c=customer(o);
    const items=await loadItems(db,o);
    order={id:o.id,no:o.order_no,name:c.name,phone:c.phone,contact:c.contact,address:c.address,city:c.city,warehouse:o.warehouse,
      version:o.version,status:o.status,day:o.business_date,canReturn:canReturn(a,o),items,
      canBook:(isModernOrder(o)?bookingActor(a,o)&&!!o.packed_at:a.role==='管理员'||a.role==='供应链'&&a.id===o.supply_user_id)
        &&['approved','packing','partial'].includes(o.status)};
  }
  const list=await rows(db,`SELECT b.*,o.order_no,o.status AS order_status,o.business_date,u.name employee,
      EXISTS(SELECT 1 FROM wholesale_customer_receipts r JOIN wholesale_shipments s ON s.id=r.shipment_id
       WHERE r.order_id=b.order_id AND s.tracking_no=b.waybill AND r.revoked_at IS NULL) receipt
    FROM biteship_progress b JOIN wholesale_orders o ON o.id=b.order_id JOIN users u ON u.id=b.actor_id WHERE ${scope.sql}
     AND ${orderId?'o.id=?':`(substr(o.business_date,1,7)=? OR substr(b.created_at,1,7)=? OR b.status NOT IN ('delivered','cancelled','rejected','denied','returned','disposed'))
       AND (instr(lower(o.order_no),lower(?)) OR instr(lower(coalesce(b.waybill,'')),lower(?)) OR instr(lower(json_extract(o.customer_json,'$.name')),lower(?)))`}
    ORDER BY b.created_at DESC LIMIT 101`,...scope.args,...(orderId?[orderId]:[month,month,q.trim(),q.trim(),q.trim()]));
  return {...settings,order,orders:orders.slice(0,100),bookings:list.slice(0,100).map(summary),more:orders.length>100||list.length>100};
}

const positive=(v,max=1000000)=>Number.isSafeInteger(v)&&v>=1&&v<=max;
function parcel(value,input){
  const {weight,length,width,height}=input;
  if(!positive(value,1e12)||!positive(weight)||![length,width,height].every(v=>positive(v,1000)))fail('请填写正整数货值、包裹实际总重量（克）及长宽高（厘米）');
  return {name:'Paket barang',quantity:1,value,weight,length,width,height};
}
const postal=x=>{if(typeof x!=='string'||!/^[1-9]\d{4}$/.test(x))fail('请填写 5 位印尼邮编');return Number(x)};
export function estimate(p){
  return {origin_postal_code:postal(p.origin),destination_postal_code:postal(p.destination),items:[parcel(p.value,p)]};
}
function contact(c){
  const name=String(c.contact||'').trim(),phone=String(c.phone||'').replace(/[ ()-]/g,'');
  const address=String(c.address||'').trim();
  if(!name||name.length>100||!(/^(?:\+?62|0)\d{7,13}$/.test(phone))||address.length<8||address.length>600)fail('请核对订单或取件点的联系人、印尼联系电话和完整地址');
  return {name,phone,address};
}
export async function prepareOrder(db,a,p,locations){
  const o=await orderFor(db,a,p.orderId),route=p.route;
  if(o.version!==p.version||!['warehouse','transfer','return'].includes(route)||['cancelled','rejected'].includes(o.status))
    fail('订单已变化，请刷新后重试',409);
  const location=locations.find(l=>l.id===p.location);
  if(!location)fail('请选择已配置的收发地点');
  if(route==='warehouse'&&(location.kind!=='warehouse'||o.warehouse&&o.warehouse!==location.name))fail('请选择出库指令中的实际仓库');
  if(route==='transfer'&&!['office','handoff'].includes(location.kind))fail('仓外直转仅使用核定的实际交接地点');
  if(route==='return'&&location.kind==='handoff')fail('退货请选择公司办公室或仓库');
  const lines=await loadItems(db,o);
  if(!Array.isArray(p.items)||!p.items.length||p.items.length>200||new Set(p.items.map(r=>r?.id)).size!==p.items.length)fail('请核对本批包裹商品数量');
  const items=p.items.map(r=>{
    const i=lines.find(x=>x.id===r?.id);
    if(!i||!positive(r.qty)||r.qty>i[route==='return'?'back':route])fail('商品数量超过本批次可发或可退数量',409);
    if(route==='transfer'&&(!i.return_id||i.location!==location.name))fail('请按仓外退货的实际交接地点分批寄送');
    return {id:i.id,sku:i.sku,qty:r.qty,value:i.unit_price*r.qty,...(route==='transfer'?{returnId:i.return_id}:{})};
  }).sort((a,b)=>a.id.localeCompare(b.id));
  const total=items.reduce((n,i)=>n+i.value,0);
  const back=route==='return';
  const rate={origin_postal_code:postal(back?p.postal:location.postal),destination_postal_code:postal(back?location.postal:p.postal),
    items:[parcel(total,p)]};
  return {o,items,location,route,rate};
}
export function orderBody(plan,choice,reference,pickup){
  const {o,rate,route,location}=plan,buyer=contact(customer(o)),base=contact(location);
  const [from,to]=route==='return'?[buyer,base]:[base,buyer];
  return {...rate,origin_contact_name:from.name,origin_contact_phone:from.phone,origin_address:from.address,
    destination_contact_name:to.name,destination_contact_phone:to.phone,destination_address:to.address,
    courier_company:choice.courier,courier_type:choice.service,origin_collection_method:'pickup',reference_id:reference,
    ...(pickup?{delivery_type:'scheduled',delivery_date:pickup.slice(0,10),delivery_time:pickup.slice(11)}:{delivery_type:'now'})};
}
export async function reserve(db,a,plan,choice,reference,pickup,environment){
  const {o,items,location,route,rate}=plan;
  await assertWritable(db);
  const scope=wholesaleScope(a);
  let guard=`EXISTS(SELECT 1 FROM wholesale_orders o WHERE o.id=? AND o.version=? AND ${scope.sql})
    AND EXISTS(SELECT 1 FROM users u WHERE u.id=? AND u.role=? AND u.active=1 AND
      (u.role<>'海运' OR EXISTS(SELECT 1 FROM execution_grants g WHERE g.user_id=u.id AND g.capability='dispatch')))`;
  const args=[o.id,o.version,...scope.args,a.id,a.role];
  if(route==='return'){
    if(!canReturn(a,o))fail('仅本单仓库执行人或管理员可预约退货',403);
  }else{
    if(!['approved','packing','partial'].includes(o.status)||!o.approved_by)fail('须先完成审批及放货流程',409);
    const money=settlement(o,...await Promise.all(['wholesale_finance_entries','wholesale_returns','wholesale_consignment_sales']
      .map(table=>rows(db,'SELECT * FROM '+table+' WHERE order_id=?',o.id))));
    if(isModernOrder(o)){
      if(!bookingActor(a,o))fail('仅本单指定仓库执行人可预约取件',403);
      await validateModernDispatch(db,a,{action:'orderShip',businessDate:indonesiaDate(),trackingNo:reference,warehouse:location.name,transfer:route==='transfer'},o,money);
      const live=currentReleaseGuard(o.id,indonesiaDate());
      guard+=' AND '+live.sql;
      args.push(...live.args);
    }else if(a.role!=='管理员'&&!(a.role==='供应链'&&a.id===o.supply_user_id))fail('仅指定的发货执行人可预约',403);
    if(o.payment_terms==='prepaid'&&money.outstanding>0)fail('请先核实全额到账',409);
  }
  const now=new Date().toISOString();
  await atomicBatch(db,[guardStatement(db,a,'biteship.reserve',guard,args),
    db.prepare('INSERT INTO biteship_bookings VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(reference,environment,o.id,o.version,route,location.name,JSON.stringify(items),JSON.stringify(rate),choice.courier,choice.service,
        choice.price,pickup,a.id,now)]);
}
export async function saveEvent(db,b,event,source,actorId=null,deliveryId=null){
  const now=new Date().toISOString();
  await assertWritable(db);
  const writes=[db.prepare('INSERT INTO biteship_events VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind(b.reference,b.revision+1,event.id,event.waybill,event.trackingId,event.status,event.price,source,actorId,now)];
  if(deliveryId)writes.push(db.prepare('INSERT INTO biteship_deliveries VALUES(?,?,?)').bind(deliveryId,b.reference,now));
  await atomicBatch(db,writes);
}
