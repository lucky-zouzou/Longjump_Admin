import {assertWritable} from './atomic.mjs';

export class WhatsAppError extends Error{
 constructor(message,status=400){super(message);this.status=status}
}
export function fail(message,status){throw new WhatsAppError(message,status)}
export const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
export async function rows(db,sql,...args){
 const r=await db.prepare(sql).bind(...args).all();
 if(!r.success||!Array.isArray(r.results))fail('读取 WhatsApp 记录失败，请刷新重试',503);
 return r.results;
}
export function normalizePhone(value){
 const peer=String(value??'').trim().replace(/[\s().-]/g,'').replace(/^\+/,'').replace(/^0(?=8)/,'62').replace(/^8/,'628');
 return /^628\d{7,11}$/.test(peer)?peer:'';
}
export async function directory(db){
 const people=new Map();
 for(const c of await rows(db,'SELECT id,name,code,phone,sales_user_id FROM wholesale_customers WHERE active=1')){
  const peer=normalizePhone(c.phone);
  if(!peer)continue;
  if(!people.has(peer))people.set(peer,[]);
  people.get(peer).push(c);
 }
 return people;
}

export async function bodyBytes(request,limit){
 if(Number(request.headers.get('content-length'))>limit)fail('WhatsApp 请求过大',413);
 const reader=request.body?.getReader(),parts=[];
 if(!reader)fail('缺少请求内容');
 let size=0;
 while(true){
  const {value,done}=await reader.read();
  if(done)break;
  size+=value.byteLength;
  if(size>limit){await reader.cancel();fail('WhatsApp 请求过大',413)}
  parts.push(value);
 }
 const bytes=new Uint8Array(size);let offset=0;
 for(const part of parts){bytes.set(part,offset);offset+=part.byteLength}
 return bytes;
}

export function parseBody(bytes){
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}
 catch{fail('请求格式错误')}
}

export function event(db,line,peer,subject,kind,ref,data,actorId=null,at=Date.now(),id=crypto.randomUUID()){
 return db.prepare('INSERT INTO whatsapp_events(id,line_id,peer,subject,kind,ref,data_json,actor_id,occurred_ms) VALUES (?,?,?,?,?,?,?,?,?)')
  .bind(id,line,peer,subject,kind,ref,JSON.stringify(data),actorId,at);
}
export async function appendOnce(db,line,peer,subject,kind,ref,data,at){
 await assertWritable(db);
 try{
  await event(db,line,peer,subject,kind,ref,data,null,at).run();
 }catch(error){
  if(!await first(db,'SELECT 1 FROM whatsapp_events WHERE line_id=? AND peer=? AND kind=? AND ref=?',line,peer,kind,ref))throw error;
 }
}
