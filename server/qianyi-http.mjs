import {parseWorkspace,workspaceHeader} from '../lib/operator-workspace.mjs';
import {qianyiError} from './qianyi-client.mjs';
export function createQianyiHandler(service,origin){return async(req,res,user)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json; charset=utf-8');
 const send=(s,b)=>{res.writeHead(s);res.end(JSON.stringify(b));};
 try{
  if(!user)throw qianyiError(401,'请先登录');
  if(req.method==='GET'){
   const params=new URL(req.url||'/api/qianyi',origin).searchParams;
   if(params.has('key'))return send(200,service.sourceDetails(user,Object.fromEntries(params)));
   const selected=parseWorkspace(req.headers[workspaceHeader]);if(selected&&user.role==='运营')user={...user,...selected,businessWorkspace:true};return send(200,service.status(user,{summary:params.get('summary')==='1'}));}
  if(req.method!=='POST')throw qianyiError(405,'请求方式不支持');
  if(req.headers.origin!==origin)throw qianyiError(403,'请求来源无效');
  let text='';for await(const chunk of req){text+=chunk;if(Buffer.byteLength(text)>8192)throw qianyiError(413,'请求过大');}
  let input;try{input=JSON.parse(text);}catch{throw qianyiError(400,'请求格式无效');}
  if(input.action==='refreshCases')return send(200,service.refreshCases(user));
  if(['previewDaily','requestDaily','approve','reject'].includes(input.action))return send(200,service.dailyReview(user,input));
  if(input.action==='reconcileDaily')return send(200,service.reconcileDaily(user,input));
  if(input.action==='confirmStock')return send(200,service.confirmStock(user,input));
  if(input.action==='mapWarehouse')return send(200,service.mapWarehouse(user,input));
  if(input.action==='configure')return send(200,service.configure(user,input));
  if(['sync','syncSources','syncStock','linkOutbound','recheckDaily'].includes(input.action)){
   const before=service.status(user);
   if(!before.admin)throw qianyiError(403,'仅管理员可以发起同步');
   if(before.running)throw qianyiError(409,'已有千易同步正在运行');
   if(!['sync','syncSources'].includes(input.action)&&before.settings.stock_source!=='qianyi')throw qianyiError(409,'请先配置千易库存接管');
   // sync validates and creates its persisted run before its first network await.
   if(input.days!==undefined&&input.days!==1&&input.days!==7)throw qianyiError(400,'同步范围请选择1天或7天');
   const result=input.action==='syncSources'?service.sync(user,{sourceOnly:true,date:input.date,days:input.days||7,request:{key:input.key,text:input.text}}):
    input.action==='recheckDaily'?service.recheckDaily(user):
    service.sync(user,input.action!=='sync'?{stockOnly:true,outboundLink:input.action==='linkOutbound'?input:null}:{date:input.date,days:input.days||1,withSources:true});
   const state=service.status(user);if(!state.running)return send(200,await result);
   void result.catch(()=>{});return send(202,state);
  }
  throw qianyiError(400,'不支持的操作');
 }catch(e){send(e.status||503,{error:e.status?e.message:'千易同步暂不可用，请检查服务状态',code:e.code||'UNAVAILABLE'});}
};}
