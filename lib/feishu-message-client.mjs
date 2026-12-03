// Official contracts: OAuth client_credentials and im-v1/message/create.
// Sending is deliberately separate from the attendance read-only client.
export class FeishuMessageError extends Error {
 constructor(code, uncertain=false){super('飞书消息未确认发送，请核对机器人权限、可用范围和发送记录');this.code=code;this.uncertain=uncertain;this.status=502;}
}
export function createFeishuMessageClient(credentials,{fetchImpl=globalThis.fetch,timeoutMs=10000,now=()=>Date.now()}={}){
 if(!/^cli_[A-Za-z0-9_-]+$/.test(credentials?.appId||'')||!credentials?.appSecret)throw new FeishuMessageError('credentials_unavailable');
 let token;
 async function request(url,body,bearer,sending=false){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
   const r=await fetchImpl(url,{method:'POST',redirect:'error',cache:'no-store',signal:controller.signal,headers:{'Content-Type':'application/json',...(bearer?{Authorization:'Bearer '+bearer}:{})},body:JSON.stringify(body)});
   if(r.status===429)throw new FeishuMessageError('rate_limited');
   if(r.status>=500||r.redirected)throw new FeishuMessageError('upstream',sending);
   if(!r.ok)throw new FeishuMessageError(r.status===401||r.status===403?'permission':'rejected');
   if(Number(r.headers.get('content-length'))>65536)throw new FeishuMessageError('invalid_response',sending);
   const reader=r.body.getReader();let raw='',size=0;const decoder=new TextDecoder();
   try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536){await reader.cancel();throw new FeishuMessageError('invalid_response',sending);}raw+=decoder.decode(part.value,{stream:true});}}finally{reader.releaseLock();}
   let data;try{data=JSON.parse(raw+decoder.decode());}catch{throw new FeishuMessageError('invalid_response',sending);}
   if(!data||data.code!==0)throw new FeishuMessageError('api_'+(Number.isInteger(data?.code)?data.code:'invalid'),sending&&data?.code===230049);
   return data;
  }catch(e){if(e instanceof FeishuMessageError)throw e;throw new FeishuMessageError(controller.signal.aborted?'timeout':'network',sending);}
  finally{clearTimeout(timer);}
 }
 async function accessToken(){
  if(token&&token.expires>now())return token.value;
  const data=await request('https://accounts.feishu.cn/oauth/v3/token',{grant_type:'client_credentials',client_id:credentials.appId,client_secret:credentials.appSecret});
  if(typeof data.access_token!=='string'||!data.access_token||data.access_token.length>16384||!Number.isInteger(data.expires_in)||data.expires_in<=0||data.expires_in>86400)throw new FeishuMessageError('invalid_token');
  if(typeof data.scope==='string'&&!data.scope.split(/\s+/).some(s=>['im:message:send_as_bot','im:message','im:message:send'].includes(s)))throw new FeishuMessageError('missing_message_scope');
  token={value:data.access_token,expires:now()+data.expires_in*1000-Math.min(60000,data.expires_in*100)};return token.value;
 }
 return {async send({userId,text,uuid}){
  if(typeof userId!=='string'||!userId.trim()||userId.length>160||/[\x00-\x20]/.test(userId)||typeof text!=='string'||!text||text.length>10000||!/^[a-zA-Z0-9_-]{1,50}$/.test(uuid||''))throw new FeishuMessageError('invalid_input');
  const data=await request('https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=user_id',{receive_id:userId,msg_type:'text',content:JSON.stringify({text}),uuid},await accessToken(),true);
  if(typeof data.data?.message_id!=='string'||!data.data.message_id||data.data.message_id.length>200)throw new FeishuMessageError('missing_receipt',true);
  return {messageId:data.data.message_id};
 }};
}
