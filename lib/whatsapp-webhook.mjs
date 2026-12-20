import {receiveWebsiteInquiry} from './website-leads.mjs';
import {inquiryHash} from './website-inquiry-auth.mjs';
import {appendOnce,bodyBytes,directory,fail,first,parseBody,WhatsAppError} from './whatsapp-core.mjs';

const reply=(text,status=200)=>new Response(text,{status,headers:{'Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8'}});
const limit=(value,n)=>typeof value==='string'?value.trim().slice(0,n):'';
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=512;
const phone=v=>typeof v==='string'&&/^628\d{7,11}$/.test(v);
function occurred(v,now){
 const ms=Number(v)*1000;
 return Number.isSafeInteger(ms)&&ms>0&&ms<=now+300000?Math.min(ms,now):null;
}
async function verify(bytes,signature,secret){
 if(!/^sha256=[a-f0-9]{64}$/.test(signature))return false;
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
 const signed=Uint8Array.from(signature.slice(7).match(/../g),pair=>parseInt(pair,16));
 return crypto.subtle.verify('HMAC',key,signed,bytes);
}

async function subjectFor(db,line,peer,people,name,text,at){
 const candidates=people.get(peer)||[];
 if(candidates.length===1)return 'c:'+candidates[0].id;
 // A shared number stays with the administrator until the source records are clarified.
 if(candidates.length>1)return 'ambiguous';
 const externalId='WA-'+await inquiryHash(line+'-'+peer);
 const existing=()=>first(db,"SELECT id FROM website_leads WHERE source='whatsapp' AND external_id=?",externalId);
 const lead=await existing();
 if(lead)return 'l:'+lead.id;
 const stamp=new Date(at).toISOString();
 try{
  const {leadId}=await receiveWebsiteInquiry(db,{
   source:'whatsapp',externalId,schemaVersion:1,revision:1,createdAt:stamp,updatedAt:stamp,
   details:{contactType:'WhatsApp',contact:'+'+peer,name,country:'ID',note:text.slice(0,2000)}
  },'whatsapp');
  return 'l:'+leadId;
 }catch(error){
  const prior=await existing();
  if(!prior)throw error;
  return 'l:'+prior.id;
 }
}

async function processPayload(db,config,payload,now){
 if(payload?.object!=='whatsapp_business_account'||!Array.isArray(payload.entry))fail('回调格式错误');
 const line=config.phoneNumberId;
 let people;
 for(const entry of payload.entry){
  if(entry?.id!==config.wabaId||!Array.isArray(entry.changes))continue;
  for(const change of entry.changes){
   const v=change?.value;
   if(change?.field!=='messages'||v?.messaging_product!=='whatsapp'||v.metadata?.phone_number_id!==line)continue;
   for(const m of Array.isArray(v.messages)?v.messages:[]){
    const peer=m?.from,at=occurred(m?.timestamp,now);
    if(!at||!validId(m.id)||!phone(peer)||!m.type||['system','reaction','unsupported','unknown'].includes(m.type))continue;
    if(await first(db,"SELECT 1 FROM whatsapp_events WHERE line_id=? AND kind='inbound' AND ref=?",line,m.id))continue;
    const contact=Array.isArray(v.contacts)?v.contacts.find(c=>c.wa_id===peer):null;
    const name=limit(contact?.profile?.name,100);
    const text=limit(m.text?.body||m.button?.text||m.interactive?.button_reply?.title||m.interactive?.list_reply?.title||m[m.type]?.caption,4096);
    const optedOut=/^(?:stop|unsubscribe|berhenti|jangan\s+(?:hubungi|kirim\s+pesan)(?:\s+lagi)?|退订|取消订阅)[.!。！\s]*$/iu.test(text);
    people??=await directory(db);
    const subject=await subjectFor(db,line,peer,people,name,text,at);
    await appendOnce(db,line,peer,subject,'inbound',m.id,{name,text,type:limit(m.type,32),optedOut},at);
   }
   for(const s of Array.isArray(v.statuses)?v.statuses:[]){
    const at=occurred(s?.timestamp,now);
    if(!at||!phone(s.recipient_id)||!validId(s.id)||!['sent','delivered','read','failed'].includes(s.status))continue;
    // Status callbacks may arrive before the POST response. Associate only by provider ID and recipient.
    await appendOnce(db,line,s.recipient_id,'','status',s.id+'#'+s.status,{id:s.id,status:s.status,callback:limit(s.biz_opaque_callback_data,64)},at);
   }
  }
 }
}

export async function handleWhatsAppWebhook(request,env,now=Date.now()){
 try{
  const c=env.readWhatsAppConfig?.();
  if(c?.enabled!==true||!c.appSecret||!c.verifyToken||!c.wabaId||!c.phoneNumberId)return reply('Disabled',404);
  if(request.method==='GET'){
   const p=new URL(request.url).searchParams,challenge=p.get('hub.challenge')||'';
   if(p.get('hub.mode')!=='subscribe'||p.get('hub.verify_token')!==c.verifyToken||!/^\d{1,100}$/.test(challenge))return reply('Forbidden',403);
   return reply(challenge);
  }
  if(request.method!=='POST')return reply('Method not allowed',405);
  const bytes=await bodyBytes(request,2*1024*1024);
  if(!await verify(bytes,request.headers.get('x-hub-signature-256')||'',c.appSecret))return reply('Forbidden',403);
  await processPayload(env.DB,c,parseBody(bytes),now);
  return reply('OK');
 }catch(error){return reply('Webhook unavailable',error instanceof WhatsAppError?error.status:503)}
}
