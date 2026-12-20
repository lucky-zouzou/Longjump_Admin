import {readCatalog} from './wholesale-catalog.mjs';
import {canReadWholesaleOrder,readWholesaleQuote} from './wholesale.mjs';
import {selectedQuote} from './wholesale-quote.mjs';
import {assertWritable,atomicBatch,guardStatement} from './atomic.mjs';
import {directory,event,fail,first,normalizePhone,rows} from './whatsapp-core.mjs';
import {uploadQuote,sendMessage} from './whatsapp-transport.mjs';
import {inquiryHash} from './website-inquiry-auth.mjs';

const DAY=86400000;
const lineOf=c=>c?.enabled===true?c.phoneNumberId:'local';
const active=c=>c?.enabled===true&&c.allowSend===true&&!!c.accessToken;
const validText=(s,min,max)=>{
 if(typeof s!=='string'||s.trim().length<min||s.length>max||/[\p{Cc}]/u.test(s.replace(/[\r\n\t]/g,'')))
  fail('请核对文字长度和内容 / Periksa panjang dan isi teks');
 return s.trim();
};
const scope="EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=? AND (role='管理员' OR (role='销售' AND COALESCE(site,'') IN ('','印尼'))))";
async function check(db,actor){
 if(!actor?.id||actor.role==='销售'&&actor.site&&actor.site!=='印尼'||
    !await first(db,'SELECT 1 WHERE '+scope,actor.id,actor.role))fail('仅限印尼销售和管理员 / Akses ditolak',403);
}

const deliveryRank={unknown:0,sending:0,accepted:1,sent:2,failed:3,delivered:4,read:5};
function recordDelivery(states,peer,d){
 for(const id of [d.id,...(d.callback?['callback:'+d.callback]:[])]){
  const key=peer+'|'+id;
  if(!states.has(key)||deliveryRank[d.status]>deliveryRank[states.get(key)])states.set(key,d.status);
 }
}
function delivery(states,peer,wamid,id){
 return states.get(peer+'|'+wamid)||states.get(peer+'|callback:'+id);
}
function rememberQuote(c,quote){
 if(!c.lastQuote||(quote.at||0)>(c.lastQuote.at||0))c.lastQuote=quote;
}

// Meta accepting a POST is not delivery evidence. Join by message ID or the opaque
// callback for a timed-out POST, and use send time even when a receipt arrives late.
async function sentQuotes(db,line,byPeer){
 const sent=await rows(db,`SELECT s.subject,s.peer,s.ref id,s.occurred_ms at_ms,
   json_extract(p.data_json,'$.items') items,json_extract(a.data_json,'$.wamid') wamid
   FROM whatsapp_events s JOIN whatsapp_events p ON p.id=s.ref AND p.line_id=s.line_id
   LEFT JOIN whatsapp_events a ON a.line_id=s.line_id AND a.kind='accepted' AND a.ref=s.ref
   WHERE s.line_id=? AND s.kind='sending' AND p.kind='prepared' AND json_extract(p.data_json,'$.type')='quote'`,line);
 const visible=sent.filter(e=>byPeer.get(e.peer)?.subjects.includes(e.subject));
 if(!visible.length)return;
 const states=new Map();
 const statuses=await rows(db,`SELECT peer,data_json FROM whatsapp_events WHERE line_id=? AND kind='status'
   AND peer IN (SELECT value FROM json_each(?))`,line,JSON.stringify([...new Set(visible.map(e=>e.peer))]));
 for(const s of statuses)recordDelivery(states,s.peer,JSON.parse(s.data_json));
 for(const e of visible){
  if(!['sent','delivered','read'].includes(delivery(states,e.peer,e.wamid,e.id)))continue;
  rememberQuote(byPeer.get(e.peer),{at:e.at_ms,source:'whatsapp',id:e.id,
   leadId:e.subject.startsWith('l:')?e.subject.slice(2):undefined,skus:JSON.parse(e.items).map(i=>i.sku)});
 }
}

async function contacts(db,actor,line,withQuotes=false){
 await check(db,actor);
 const admin=actor.role==='管理员';
 const [people,leads,marks]=await Promise.all([
  directory(db),
  rows(db,`SELECT l.id,l.external_id,l.customer_id,l.owner_id,l.status,l.profile_json,l.business_kind,l.version,l.source,
      json_extract(l.source_json,'$.details.contact') AS incoming_phone,q.quoted_at
    FROM website_leads l LEFT JOIN (
      SELECT lead_id,MAX(created_at) quoted_at FROM website_lead_events
      WHERE json_extract(detail_json,'$.status')='quoted' GROUP BY lead_id
    ) q ON q.lead_id=l.id
    WHERE country='印尼' AND (
     (source='whatsapp' AND EXISTS(SELECT 1 FROM whatsapp_events e WHERE e.line_id=? AND e.subject='l:'||l.id AND e.kind='inbound'))
     OR (source NOT IN ('whatsapp','distributor-application') AND business_kind='wholesale'
      AND json_extract(source_json,'$.details.contactType')='WhatsApp'
      AND (status='quoted' OR (status='converted' AND q.quoted_at IS NOT NULL))))
    ORDER BY (source='whatsapp') DESC,q.quoted_at DESC`,line),
  rows(db,`SELECT subject,peer,MAX(CASE WHEN kind='inbound' THEN occurred_ms END) incoming,
    MAX(CASE WHEN kind IN ('accepted','note','draft') THEN occurred_ms END) handled
    FROM whatsapp_events WHERE line_id=? GROUP BY subject,peer`,line)
 ]);
 const byPeer=new Map();
 for(const [peer,list] of people){
  if(list.length>1){
   if(admin)byPeer.set(peer,{key:'ambiguous:'+peer,peer,name:'',blocked:'ambiguous',subjects:['ambiguous']});
   continue;
  }
  const [c]=list,key='c:'+c.id;
  if(admin||c.sales_user_id===actor.id)byPeer.set(peer,{key,peer,customerId:c.id,name:c.name,code:c.code,subjects:[key],owner:c.sales_user_id,phone:c.phone});
 }
 for(const l of leads){
  const p=JSON.parse(l.profile_json),peer=normalizePhone(l.incoming_phone),key='l:'+l.id;
  if(!peer)continue;
  const quoted=l.status==='quoted'||l.status==='converted'&&l.quoted_at;
  const stamp={source:'lead',leadId:l.id,at:Date.parse(l.quoted_at)||null};
  if(l.customer_id){
   const customer=byPeer.get(peer);
   if(l.customer_id===customer?.customerId&&customer.owner===l.owner_id&&normalizePhone(p.phone)===peer){
    customer.subjects.push(key);
    if(quoted)rememberQuote(customer,stamp);
    if(l.status==='converted'&&l.business_kind==='wholesale')
     (customer.links??=new Map()).set(key,{websiteLeadId:l.id,websiteInquiryId:l.external_id});
   }
  }else if(!people.has(peer)&&(admin||l.owner_id===actor.id)){
   const blocked=l.status==='closed'?'closed':normalizePhone(p.phone)!==peer?'changed':!l.owner_id?'unassigned':'';
   if(!byPeer.has(peer))byPeer.set(peer,{key,peer,leadId:l.id,name:p.name||p.contact,subjects:[key],owner:l.owner_id,version:l.version,blocked});
   const lead=byPeer.get(peer);
   if(quoted&&lead.owner===l.owner_id&&blocked!=='changed')rememberQuote(lead,stamp);
  }
 }
 for(const m of marks){
  const c=byPeer.get(m.peer);
  if(!c?.subjects.includes(m.subject))continue;
  c.incoming=Math.max(c.incoming||0,m.incoming||0);
  c.handled=Math.max(c.handled||0,m.handled||0);
 }
 if(withQuotes)await sentQuotes(db,line,byPeer);
 return [...byPeer.values()];
}
const sanitized=({key,name,peer,customerId,code,leadId,blocked,incoming,handled,lastQuote})=>({key,name,peer,customerId,code,leadId,blocked,incoming,handled,lastQuote});
async function resolve(db,actor,line,key){
 const contact=(await contacts(db,actor,line)).find(c=>c.key===key);
 if(!contact)fail('客户归属或号码已变化 / Kontak tidak tersedia',403);
 return contact;
}
async function history(db,line,c,now){
 const log=await rows(db,`SELECT id,kind,seq,ref,data_json,occurred_ms,subject FROM whatsapp_events
   WHERE line_id=? AND peer=? AND (subject IN (SELECT value FROM json_each(?)) OR kind IN ('status','revoke')
   OR (kind='inbound' AND json_extract(data_json,'$.optedOut')=1)) ORDER BY seq`,line,c.peer,JSON.stringify(c.subjects));
 const audience=new Set(c.subjects),timeline=[],drafts=new Map(),states=new Map();
 let consent=false,consentSeq=0,latest=0;
 for(const e of log){
  const d=JSON.parse(e.data_json),visible=audience.has(e.subject);
  if(e.kind==='consent'||e.kind==='revoke'||e.kind==='inbound'&&d.optedOut){
   consent=e.kind==='consent';consentSeq=e.seq;
  }
  if(e.kind==='status'){
   recordDelivery(states,c.peer,d);
   continue;
  }
  if(!visible)continue;
  const item={id:e.id,kind:e.kind,at:e.occurred_ms,text:d.text||'',type:d.type};
  if(e.kind==='prepared'){drafts.set(e.id,d);continue}
  if(e.kind==='inbound')latest=Math.max(latest,e.occurred_ms);
  if(e.kind==='sending'){
   const sent=drafts.get(e.ref);
   if(sent)timeline.push({...item,id:e.ref,kind:'outbound',type:sent.type,text:sent.text,items:sent.items});
  }else if(['accepted','failed','unknown'].includes(e.kind)){
   const sent=drafts.get(e.ref);
   if(sent){sent.state=e.kind;sent.wamid=d.wamid}
  }else timeline.push(item);
 }
 for(const m of timeline.filter(x=>x.kind==='outbound')){
  const d=drafts.get(m.id);
  m.status=delivery(states,c.peer,d.wamid,m.id)||d.state||'sending';
 }
 const until=latest?latest+DAY:0;
 timeline.sort((a,b)=>a.at-b.at);
 return {consent,consentSeq,windowOpen:until>now,until,timeline:timeline.slice(-80)};
}

export async function readWhatsApp(db,actor,key,config={},now=Date.now()){
 const line=lineOf(config);
 if(!key){
  const people=await contacts(db,actor,line,true);
  return {today:new Date(now+25200000).toISOString().slice(0,10),contacts:people.map(sanitized),connected:config.enabled===true,canSend:active(config),
   template:config.template?.approved?config.template.body:''};
 }
 const c=await resolve(db,actor,line,key);
 return {contact:sanitized(c),...await history(db,line,c,now)};
}

async function quote(db,actor,items){
 if(!Array.isArray(items)||!items.length||items.length>15||new Set(items.map(r=>r?.sku)).size!==items.length)
  fail('请选择 1–15 个不同 SKU / Pilih 1–15 SKU berbeda');
 const [snapshot,catalog]=await Promise.all([readWholesaleQuote(db,actor),readCatalog(db,actor)]);
 const {rows:products,changed}=selectedQuote(snapshot,new Map(items.map(r=>[r?.sku,r?.version])),actor.id);
 if(changed.length)fail('报价已变化，请刷新目录 / Harga berubah, muat ulang katalog',409);
 let total=0;
 const lines=products.map((p,i)=>{
  const {qty,version}=items[i],product=catalog.products.find(row=>row.sku===p.sku);
  if(!p.photoId)fail(p.sku+' 缺少主图 / Foto belum tersedia');
  if(!Number.isSafeInteger(qty)||qty<=0||qty>1000000||product?.stockStatus!=='ready'||product.available<qty)
    fail(p.sku+' 请核对可接单库存和数量 / Periksa stok dan jumlah',409);
  total+=qty*p.standardPrice;
  if(!Number.isSafeInteger(total))fail('报价总额过大 / Nilai terlalu besar');
  return {...p,qty,version};
 });
 return {type:'quote',items:lines,date:snapshot.date,
   text:'Penawaran LOONG JUMP · '+snapshot.date+'\n'+lines.map(p=>p.sku+' × '+p.qty+' @ Rp'+p.standardPrice.toLocaleString('id-ID')).join('\n')+
    '\nTotal Rp'+total.toLocaleString('id-ID')+' sebelum ongkir. Mohon konfirmasi jumlah dan alamat pengiriman. Harga dan stok dikonfirmasi kembali saat pemesanan.'};
}
async function compose(db,actor,c,p,config){
 if(p.type==='template'){
  if(!config.template?.approved)fail('未配置已核准模板 / Templat belum tersedia');
  return {type:p.type,name:config.template.name,text:config.template.body};
 }
 if(p.type==='message')return {type:p.type,text:validText(p.text,1,1000)};
 if(p.type==='quote'){
  const packet=await quote(db,actor,p.items);
  if(packet.text.length>1000)fail('报价内容过长，请拆分 / Pisahkan penawaran');
  return packet;
 }
 if(p.type==='order'&&c.customerId){
  const order=await first(db,'SELECT * FROM wholesale_orders WHERE id=? AND customer_id=? AND site=?',validText(p.orderId,1,120),c.customerId,'印尼');
  if(!order||!canReadWholesaleOrder(actor,order))fail('无权查看原单 / Pesanan tidak tersedia',403);
  const status={approved:'disetujui',packing:'sedang dikemas',partial:'dikirim sebagian',completed:'seluruh produk sudah dikirim'}[order.status];
  if(!status)fail('订单暂不能发送通知 / Status pesanan belum sesuai');
  return {type:p.type,orderId:order.id,text:'LOONG JUMP · Pesanan '+order.order_no+' · '+status+'. Silakan balas jika ada pertanyaan.'};
 }
 fail('请核对消息类型 / Periksa jenis pesan');
}

function memberGuard(db,actor,c,line,kind,extra='1',args=[]){
 const customer=!!c.customerId;
 const gate=customer?'EXISTS(SELECT 1 FROM wholesale_customers WHERE id=? AND sales_user_id=? AND active=1 AND phone=?)':
  "EXISTS(SELECT 1 FROM website_leads WHERE id=? AND owner_id=? AND version=? AND country='印尼' AND customer_id IS NULL AND status<>'closed' AND (source='whatsapp' OR (source<>'distributor-application' AND status='quoted' AND business_kind='wholesale' AND json_extract(source_json,'$.details.contactType')='WhatsApp')))";
 return guardStatement(db,actor,'whatsapp.'+kind,scope+' AND '+gate+' AND ('+extra+')',
  [actor.id,actor.role,...(customer?[c.customerId,c.owner,c.phone]:[c.leadId,c.owner,c.version]),...args],crypto.randomUUID(),{line,kind});
}

async function validateDraft(db,actor,config,id,now){
 const line=lineOf(config);
 const original=await first(db,"SELECT * FROM whatsapp_events WHERE id=? AND line_id=? AND actor_id=? AND kind='prepared'",validText(id,1,100),line,actor.id);
 if(!original||now-original.occurred_ms>=600000)fail('预览已过期，请重新核对 / Buat pratinjau baru',409);
 const c=await resolve(db,actor,line,original.subject);
 if(c.blocked||c.peer!==original.peer)fail('客户号码已变化 / Nomor berubah',409);
 const saved=JSON.parse(original.data_json);
 const h=await history(db,line,c,now);
 if(!h.consent||saved.consentSeq!==h.consentSeq)fail('请先核实客户授权并重新预览 / Periksa persetujuan pelanggan',409);
 if(!h.windowOpen&&saved.type!=='template')fail('已超过 24 小时，请改用核准模板 / Gunakan templat disetujui',409);
 const packet=await compose(db,actor,c,saved,config);
 if(JSON.stringify({...packet,consentSeq:h.consentSeq})!==original.data_json)fail('报价、图片或订单已变化，请重新预览 / Pratinjau kedaluwarsa',409);
 return {c,packet,seq:h.consentSeq};
}


async function send(db,actor,p,config,{clock,bucket,fetcher}){
 if(!active(config))fail('尚未开通发送 / Pengiriman belum aktif',409);
 if(p.confirmed!==true)fail('请确认收件人及消息 / Konfirmasikan penerima dan pesan');
 const now=clock(),line=lineOf(config),id=p.id;
 const {c,packet,seq}=await validateDraft(db,actor,config,id,now);
 const digest=await inquiryHash(JSON.stringify(packet));
 // Claim once, before contacting Meta. An ambiguous response never triggers a blind retry.
 const guard=`NOT EXISTS(SELECT 1 FROM whatsapp_events e WHERE e.line_id=? AND e.kind='sending'
  AND (e.ref=? OR (e.peer=? AND json_extract(e.data_json,'$.digest')=? AND e.occurred_ms>? AND
    NOT EXISTS(SELECT 1 FROM whatsapp_events d WHERE d.kind='failed' AND d.ref=e.ref)))) AND
  NOT EXISTS(SELECT 1 FROM whatsapp_events WHERE line_id=? AND peer=? AND seq>? AND
   (kind IN ('revoke','consent') OR (kind='inbound' AND json_extract(data_json,'$.optedOut')=1)))`;
 await atomicBatch(db,[memberGuard(db,actor,c,line,'send',guard,[line,id,c.peer,digest,now-600000,line,c.peer,seq]),
   event(db,line,c.peer,c.key,'sending',id,{digest},actor.id,now)]);
 const finish=(state,data={})=>event(db,line,c.peer,c.key,state,id,data,actor.id,clock()).run();
 let attempted=false;
 try{
  const media=packet.type==='quote'?await uploadQuote(db,bucket,actor,packet,config,fetcher):null;
  await assertWritable(db);
  await validateDraft(db,actor,config,id,clock());
  attempted=true;
  const wamid=await sendMessage(c.peer,packet,media,id,config,fetcher);
  await finish('accepted',{wamid});
  return {ok:true,status:'accepted'};
 }catch(error){
  const uncertain=attempted&&!error.rejected;
  await finish(uncertain?'unknown':'failed');
  if(uncertain)fail('发送结果待核对，请查看回执，勿重复发送 / Status belum pasti, jangan kirim ulang',409);
  if(error.status===400||error.status===409)throw error;
  fail('发送失败，请核对权限、文件或服务配置 / Pengiriman gagal, periksa akses dan konfigurasi',503);
 }
}

export async function actWhatsApp(db,actor,p,config={},options={}){
 const {clock=Date.now,fetcher=fetch,bucket}=options;
 const line=lineOf(config),now=clock();
 await check(db,actor);
 await assertWritable(db);
 if(!p||typeof p!=='object')fail('请求无效 / Permintaan tidak valid');
 if(p.action==='send')return send(db,actor,p,config,{clock,bucket,fetcher});
 const c=await resolve(db,actor,line,p.key);
 if(c.blocked||p.peer!==c.peer)fail('请刷新并核对客户归属与号码 / Periksa penanggung jawab dan nomor',409);
 const save=async(kind,data,ref='',id=crypto.randomUUID())=>{
  await atomicBatch(db,[memberGuard(db,actor,c,line,kind),event(db,line,c.peer,c.key,kind,ref,data,actor.id,now,id)]);
  return {ok:true,id};
 };
 if(['consent','revoke','note'].includes(p.action)){
  if(p.action!=='note'&&(p.confirmed!==true||config.enabled!==true))fail('请先核对客户意愿 / Periksa persetujuan pelanggan');
  return save(p.action,{text:validText(p.text,4,500)});
 }
 if(p.action==='preview'){
  const h=await history(db,line,c,now);
  const packet=await compose(db,actor,c,p,config);
  const result=await save('prepared',{...packet,consentSeq:h.consentSeq});
  return {...result,packet,peer:c.peer,canSend:active(config)&&h.consent&&(h.windowOpen||packet.type==='template')};
 }
 if(p.action==='draft'){
  if(!c.customerId||p.confirmed!==true)fail('先核实客户确认购买的依据 / Konfirmasikan bukti pembelian');
  const basis=validText(p.text,4,250);
  const prepared=await first(db,`SELECT id,subject,data_json FROM whatsapp_events WHERE line_id=? AND subject IN (SELECT value FROM json_each(?))
    AND peer=? AND kind='prepared' AND id=?`,line,JSON.stringify(c.subjects),c.peer,validText(p.id,1,100));
  if(!prepared||JSON.parse(prepared.data_json).type!=='quote')fail('未找到报价 / Penawaran tidak tersedia');
  const link=c.links?.get(prepared.subject);
  if(prepared.subject!==c.key&&!link)fail('请核对报价对应的原询盘 / Periksa prospek asal',409);
  const old=JSON.parse(prepared.data_json),fresh=await quote(db,actor,old.items);
  if(JSON.stringify(old.items)!==JSON.stringify(fresh.items))fail('报价已变化，请重新核实 / Harga berubah',409);
  const draft=await first(db,"SELECT data_json FROM whatsapp_events WHERE line_id=? AND kind='draft' AND ref=?",line,p.id);
  if(!draft)await save('draft',{text:basis},p.id);
  return {ok:true,seed:{customerId:c.customerId,...link,note:'WhatsApp · '+p.id+' · '+(draft?JSON.parse(draft.data_json).text:basis),
   whatsappItems:fresh.items.map(i=>({sku:i.sku,qty:String(i.qty),unitPrice:String(i.standardPrice),priceVersion:i.version,
    productColor:'',productSize:'',priceRequestId:''}))}};
 }
 fail('操作无效 / Tindakan tidak valid');
}
