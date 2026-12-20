import {readFileSync,realpathSync,statSync} from 'node:fs';
import {resolve,isAbsolute,sep} from 'node:path';
import {createHmac,timingSafeEqual} from 'node:crypto';
import {assertWritable} from '../lib/atomic.mjs';
import {readPayload} from '../lib/sales-fx.mjs';
import {authorize,estimate,fail,first,orderBody,orderFor,prepareOrder,readLogistics,reserve,rows,saveEvent} from '../lib/biteship.mjs';

const endpoint='https://api.biteship.com/v1';
const key=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,120}$/.test(x);
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
function configuration(){
  const path=process.env.LOONGJUMP_BITESHIP_FILE;
  if(!path)return {};
  const file=realpathSync(path),stat=statSync(file);
  if(!isAbsolute(path)||!stat.isFile()||stat.size>65536||
    ['public','dist','dist-node'].some(d=>file.startsWith(resolve(d)+sep)))throw Error('private file required');
  return JSON.parse(readFileSync(file,'utf8'));
}
function resolveConfig(getConfig){
  try{
    const c=getConfig();
    if(c.enabled!==true)return {enabled:false,locations:[]};
    if(!['test','live'].includes(c.environment)||!/^biteship_(test|live)\.[!-~]{5,500}$/.test(c.apiKey)||
      !c.apiKey.startsWith('biteship_'+c.environment+'.')||!Array.isArray(c.couriers)||!c.couriers.length||
      c.couriers.length>20||!c.couriers.every(key))throw Error();
    const locations=c.locations||[];
    if(!Array.isArray(locations)||locations.length>100||locations.some(l=>!key(l.id)||!['warehouse','office','handoff'].includes(l.kind)||
      typeof l.name!=='string'||!l.name.trim()||l.name.length>160||!/^[1-9]\d{4}$/.test(l.postal))||
      new Set(locations.map(l=>l.id)).size!==locations.length||new Set(locations.map(l=>l.name)).size!==locations.length)throw Error();
    return {...c,locations,booking:c.booking===true&&locations.length>0};
  }catch{fail('Biteship 配置无效，请检查环境、密钥、承运商和取件点',503)}
}
async function api(fetcher,c,path,payload){
  let out,status;
  try{
    const res=await fetcher(endpoint+path,{method:payload?'POST':'GET',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},
      body:payload?JSON.stringify(payload):undefined,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});
    status=res.status;
    out=await readPayload(res);
    if(!res.redirected&&res.ok&&out?.success===true)return out;
  }catch{/* Only report the sanitized error below. */}
  if(path==='/orders'&&(status===401||status===403))fail('Biteship 未授权，未生成运单',403);
  fail('Biteship 暂无可核实结果，请检查授权、地址或服务状态',502);
}
function rates(report,c){
  if(!Array.isArray(report.pricing))fail('承运商报价不完整，请重新查询',502);
  const map=new Map();
  for(const r of report.pricing){
    const courier=r.courier_code,service=r.courier_service_code;
    if(!key(courier)||!key(service)||!c.couriers.includes(courier)||r.currency!=='IDR'||
      !Array.isArray(r.available_collection_method)||!r.available_collection_method.includes('pickup')||
      !Number.isSafeInteger(r.price)||r.price<0||r.service_type==='instant')continue;
    const id=courier+':'+service;
    if(map.has(id))fail('同一承运服务返回多条报价，暂不能预约',409);
    map.set(id,{id,courier,service,price:r.price,name:[r.courier_name||courier,r.courier_service_name||service].join(' · ').slice(0,110),duration:String(r.duration||'').slice(0,80)});
  }
  return [...map.values()].sort((a,b)=>a.price-b.price);
}
const stateList=['confirmed','scheduled','allocated','picking_up','picked','cancelled','on_hold','in_transit','dropping_off','return_in_transit','returned','rejected','disposed','courier_not_found','delivered'];
const awb=value=>typeof value==='string'&&/^[a-zA-Z0-9./_-]{1,160}$/.test(value);
function verified(record,b,id){
  const courier=record.courier||{};
  if(!key(record.id)||id&&id!==record.id||record.reference_id!==b.reference||
    record.currency&&record.currency!=='IDR'||!stateList.includes(record.status)||
    courier.company&&courier.company!==b.courier||courier.type&&courier.type!==b.service||
    courier.waybill_id&&!awb(courier.waybill_id)||courier.tracking_id&&!key(courier.tracking_id)||
    record.price!=null&&(!Number.isSafeInteger(record.price)||record.price<0))
    fail('外部物流单号、服务或状态与原预约不符，请核对',409);
  return {id:record.id,waybill:courier.waybill_id||b.waybill||null,trackingId:courier.tracking_id||b.tracking_id||null,
    status:record.status,price:record.price??null};
}
function pickupTime(value){
  if(!value)return '';
  const date=Date.parse(value+':00+07:00');
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)||!Number.isFinite(date)||
     new Date(date+7*3600000).toISOString().slice(0,16)!==value||date<=Date.now())fail('须选择未来的雅加达取件时间');
  return value;
}
function sign(c,actor,plan,option,pickup,ts){
  // Authorize only a previously displayed estimate for the exact order, origin and parcel.
  const data=[actor.id,plan.o.id,plan.o.version,plan.o.customer_json,plan.location,plan.route,plan.items,plan.rate,option.id,option.price,pickup,ts];
  return createHmac('sha256',c.apiKey).update(JSON.stringify(data)).digest('hex');
}
const latest=(db,reference)=>first(db,'SELECT * FROM biteship_latest WHERE reference=?',reference);
const noResult=status=>({id:null,waybill:null,trackingId:null,price:null,status});
export function createBiteship(db,{getConfig=configuration,fetcher=fetch}={}){
  const settings=()=>resolveConfig(getConfig);
  const ratesFor=async(c,rate)=>rates(await api(fetcher,c,'/rates/couriers',{...rate,couriers:c.couriers.join(',')}),c);
  async function list(actor,filter={}){
    let c,warning='';
    try{c=settings()}catch(e){c={enabled:false,locations:[]};warning=e.message}
    return readLogistics(db,actor,filter,{enabled:c.enabled,environment:c.environment,warning,booking:!!c.booking,
      locations:c.locations.map(({id,name,kind,postal})=>({id,name,kind,postal:String(postal)}))});
  }
  async function refresh(c,b,source,actorId=null,deliveryId=null,recoverId=null){
    if(!b||b.environment!==c.environment||!key(b.provider_id||recoverId))fail('请使用对应环境的 Biteship 订单编号',409);
    const id=b.provider_id||recoverId;
    if(deliveryId&&await first(db,'SELECT 1 FROM biteship_deliveries WHERE reference=? AND delivery_id=?',b.reference,deliveryId))return {replayed:true};
    const data=await api(fetcher,c,'/orders/'+encodeURIComponent(id));
    const event=verified(data,b,id);
    await saveEvent(db,b,event,source,actorId,deliveryId);
    return {ok:true,status:event.status};
  }
  async function mutate(actor,p){
    const a=await authorize(db,actor),c=settings();
    if(!c.enabled)fail('Biteship 暂未开启，可继续使用原有手工物流登记',409);
    if(p?.action==='estimate')return {rates:await ratesFor(c,estimate(p))};
    if(p?.action==='refresh'||p?.action==='recover'){
      await assertWritable(db);
      const b=await latest(db,String(p.reference||''));
      if(!b)fail('未找到物流预约',404);
      await orderFor(db,a,b.order_id);
      if(p.action==='recover'&&(b.provider_id||!['unknown','submitting'].includes(b.status)||a.id!==b.actor_id&&a.role!=='管理员'))fail('仅原预约人或管理员可补关联未确认的运单',403);
      return refresh(c,b,p.action==='recover'?'recover':'manual',a.id,null,p.action==='recover'?p.providerId:null);
    }
    if(!['quote','book'].includes(p?.action))fail('物流操作无效');
    const plan=await prepareOrder(db,a,p,c.locations);
    const pickup=pickupTime(p.pickup);
    if(p.action==='quote'){
      const opts=await ratesFor(c,plan.rate),at=Date.now();
      return {rates:opts.map(o=>({...o,ts:at,proof:sign(c,a,plan,o,pickup,at)}))};
    }
    if(!c.booking||p.confirmed!==true||p.environment!==c.environment)fail('未开启预约或尚未确认本次取件',409);
    const r=p.choice;
    if(!r||!Number.isSafeInteger(r.ts)||r.ts>Date.now()||Date.now()-r.ts>600000||
      !same(sign(c,a,plan,r,pickup,r.ts),r.proof))fail('请重新查询运费并核对本单资料',409);
    const choice=(await ratesFor(c,plan.rate)).find(x=>x.id===r.id&&x.price===r.price);
    if(!choice)fail('运费或服务已改变，请重新查询并确认',409);
    const ref='LJ-'+crypto.randomUUID(),body=orderBody(plan,choice,ref,pickupTime(pickup));
    // Reserve the route before any chargeable action. Never automatically retry an uncertain creation.
    await reserve(db,a,plan,choice,ref,pickup,c.environment);
    const b={reference:ref,revision:0,courier:choice.courier,service:choice.service};
    let e;
    try{e=verified(await api(fetcher,c,'/orders',body),b,null)}
    catch(error){e=noResult(error.status===403?'denied':'unknown')}
    try{await saveEvent(db,b,e,'booking',a.id)}
    catch{fail('预约结果待核对，请刷新并按内部预约号 '+ref+' 核对，勿再次预约',409)}
    return {reference:ref,status:e.status,waybill:e.waybill};
  }
  async function webhook(request){
    const c=settings(),secret=c.webhookSecret;
    if(!c.enabled||typeof secret!=='string'||secret.length<20||!same(secret,request.headers.get('x-loongjump-biteship')))
      fail('Webhook 未授权',403);
    const raw=await readBody(request);
    if(!raw)return {ok:true}; // Biteship sends an empty POST when the URL is registered.
    let body;
    try{body=JSON.parse(raw)}catch{fail('Webhook 内容无效')}
    if(!['order.status','order.price'].includes(body?.event)||!key(body?.order_id))return {ignored:true};
    const delivery=request.headers.get('x-biteship-delivery-id');
    if(delivery&&!awb(delivery))fail('Webhook 投递编号无效');
    const b=await first(db,'SELECT * FROM biteship_latest WHERE provider_id=? AND environment=?',body.order_id,c.environment);
    if(!b)return {ignored:true};
    // The notification is just a hint. No amount, status, recipient or link is accepted from it.
    return refresh(c,b,'webhook',null,delivery);
  }
  let running=false;
  async function tick(){
    if(running)return;
    running=true;
    try{
      const c=settings();
      if(!c.enabled||c.automatic!==true)return;
      await assertWritable(db);
      const list=await rows(db,`SELECT * FROM biteship_latest WHERE environment=? AND provider_id IS NOT NULL
        AND status NOT IN ('cancelled','returned','rejected','disposed','delivered')
        AND checked_at<=? ORDER BY checked_at LIMIT 30`,c.environment,new Date(Date.now()-30*60000).toISOString());
      for(const b of list){
        try{await refresh(c,b,'timer')}catch{console.warn('Biteship 物流状态待读取',b.reference)}
      }
    }catch{console.warn('Biteship 定时查询不可用，请检查配置或维护状态')}
    finally{running=false}
  }
  return {list,mutate,webhook,tick};
}
async function readBody(req){
  const reader=req.body?.getReader();
  if(!reader)return '';
  let bytes=0,text='';
  const decoder=new TextDecoder();
  while(true){
    const {done,value}=await reader.read();
    if(done)break;
    bytes+=value.byteLength;
    if(bytes>65536){await reader.cancel();fail('Webhook 过大',413)}
    text+=decoder.decode(value,{stream:true});
  }
  return text+decoder.decode();
}
