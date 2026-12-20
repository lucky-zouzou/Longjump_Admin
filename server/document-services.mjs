import {createHash,sign} from 'node:crypto';
import {readFileSync,realpathSync,statSync} from 'node:fs';
import {isAbsolute,resolve,sep} from 'node:path';
import {assertWritable} from '../lib/atomic.mjs';
import {documentKinds,extractDocument} from '../lib/document-fields.mjs';
import {materialConfig,probeMaterialBucket} from '../lib/material-storage.mjs';
import {IMPORT_SCHEMAS} from '../lib/tabular-import.mjs';
import {operatorWorkspaceActor} from '../lib/operator-workspace.mjs';
import {financeMode} from '../lib/finance-scope.mjs';

const tokenUrl='https://oauth2.googleapis.com/token';
const XLSX='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const formats={'application/vnd.google-apps.spreadsheet':'xlsx',[XLSX]:'xlsx','text/csv':'csv','application/vnd.ms-excel':'xls'};
const digest=x=>createHash('sha256').update(x).digest('hex');
const json64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status})};
const finance=['bank','ksher','ads'];
const targets=new Set([...Object.keys(IMPORT_SCHEMAS),...finance]);
const roles=['管理员','财务','销售','运营','运营主管','供应链','工厂','海运','新品开发'];
const activeActor=async(db,a)=>{
 if(!a?.id||!roles.includes(a.role)||a.financeMode==='scoped'||
   !(await db.prepare('SELECT 1 FROM users WHERE id=? AND role=? AND active=1').bind(a.id,a.role).first())||
   await financeMode(db,a)==='scoped')fail('当前账号不可使用此资料来源',403);
 if(a.role==='运营'){
  const live=await operatorWorkspaceActor(db,a,{site:a.site,channel:a.channel});
  if(!live||live.site!==a.site||live.channel!==a.channel)fail('请重新确认当前运营工作区',403);
 }
};
function readPrivate(name){
 if(!isAbsolute(name))throw Error('private path required');
 const path=realpathSync(name),info=statSync(path);
 if(!info.isFile()||info.size>128*1024||['public','dist','dist-node'].some(dir=>path.startsWith(resolve(dir)+sep)))throw Error('private file required');
 return JSON.parse(readFileSync(path,'utf8'));
}
function settings(){
 const name=process.env.LOONGJUMP_DOCUMENTS_FILE;
 if(!name)return {};
 return readPrivate(name);
}
export function readR2Settings(name){
 if(!name)return null;
 try{
  const r=readPrivate(name);
  if(r.enabled!==true)return {};
  if(!/^[a-f0-9]{32}$/.test(r.accountId)||typeof r.accessKey!=='string'||typeof r.secretKey!=='string')throw Error();
  const env={MATERIALS_ENABLED:'1',MATERIALS_S3_ENDPOINT:'https://'+r.accountId+'.r2.cloudflarestorage.com',
    MATERIALS_S3_BUCKET:r.bucket,MATERIALS_S3_REGION:'auto',MATERIALS_S3_ACCESS_KEY:r.accessKey,MATERIALS_S3_SECRET_KEY:r.secretKey};
  materialConfig(env);return env;
 }catch{console.warn('私有素材配置不可用，签发已关闭');return {}}
}
async function body(response,max){
 if(!response.ok||response.redirected||!response.body||Number(response.headers.get('content-length'))>max)throw Error('upstream unavailable');
 const reader=response.body.getReader(),parts=[];
 let size=0;
 for(;;){
  const {done,value}=await reader.read();if(done)break;
  size+=value.length;
  if(size>max){await reader.cancel();throw Error('response too large')}
  parts.push(value);
 }
 return Buffer.concat(parts);
}
async function json(response,max=65536){return JSON.parse((await body(response,max)).toString('utf8'))}
function identity(config){
 const account=readPrivate(config.serviceAccountFile);
 if(account.type!=='service_account'||!account.client_email||!account.private_key)throw Error('account unavailable');
 return account;
}
function validatedReports(config){
 const reports=config.drive?.enabled===true?config.drive.reports:[];
 if(!Array.isArray(reports)||reports.length>50||new Set(reports.map(r=>r.key)).size!==reports.length||
   reports.some(r=>!r||!/^[\w-]{1,64}$/.test(r.key||'')||!/^[\w-]{5,200}$/.test(r.fileId||'')||
    typeof r.label!=='string'||!r.label.trim()||r.label.length>100||!targets.has(r.target)||
    !Array.isArray(r.readers)||r.readers.some(u=>typeof u!=='string'||!u.trim())))throw Error('invalid mapping');
 return reports;
}
function visible(r,a,costAllowed){
 if(a.role==='管理员')return true;
 if(!r.readers.includes(a.id))return false;
 if(r.target==='costTicket'&&!costAllowed)return false;
 if(finance.includes(r.target)&&a.role!=='财务')return false;
 if(a.role==='运营'&&(!r.site||!r.channel||r.site!==a.site||r.channel!==a.channel))return false;
 return true;
}
const imageType=b=>b[0]===255&&b[1]===216&&b[2]===255?'image/jpeg':
 b.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'image/png':
 b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP'?'image/webp':'';
const limits={image:4*1024*1024,report:4*1024*1024};
export function createDocuments(db,env,{getConfig=settings,fetcher=fetch,now=Date.now,getIdentity=identity}={}){
 const access=new Map(),snapshots=new Map(),flights=new Map(),quota=new Map();
 const time=()=>new Date(now()).toISOString();
 const request=(url,options={})=>fetcher(url,{...options,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(18000)});
 const conf=()=>{try{return getConfig()}catch{fail('请管理员核对资料服务私有配置',503)}};
 const mappings=c=>{try{return validatedReports(c)}catch{fail('请管理员核对共享表授权范围和编号',503)}};
 const record=async(kind,source,version,hash,status,a)=>db.prepare('INSERT INTO document_sync_events VALUES (?,?,?,?,?,?,?,?)')
   .bind(crypto.randomUUID(),kind,source,version,hash,status,a?.id||null,time()).run();
 const latest=(kind,id)=>db.prepare('SELECT checked_at,status,version FROM document_sync_events WHERE kind=? AND source_key=? ORDER BY checked_at DESC,rowid DESC LIMIT 1').bind(kind,id).first();
 async function token(c,scope){
  const sa=getIdentity(c),id=digest(sa.client_email+sa.private_key+scope),prior=access.get(id);
  if(prior&&prior.until>now())return prior.token;
  const iat=Math.floor(now()/1000);
  const data=json64({alg:'RS256',typ:'JWT'})+'.'+json64({iss:sa.client_email,scope:'https://www.googleapis.com/auth/'+scope,aud:tokenUrl,iat,exp:iat+3600});
  const assertion=data+'.'+sign('RSA-SHA256',Buffer.from(data),sa.private_key).toString('base64url');
  const result=await json(await request(tokenUrl,{method:'POST',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})}));
  if(typeof result.access_token!=='string'||!result.access_token||!(result.expires_in>0))throw Error('authorization unavailable');
  if(access.size>6)access.clear();
  access.set(id,{until:now()+Math.min(result.expires_in-90,3300)*1000,token:result.access_token});
  return result.access_token;
 }
 function checkQuota(user,limit){
  const n=now(),events=(quota.get(user)||[]).filter(t=>t>n-60000);
  if(events.length>=limit)fail('操作较频繁，请一分钟后重试',429);
  events.push(n);quota.set(user,events);
 }
 async function vision(a,kind,bytes,mime){
  await activeActor(db,a);
  bytes=Buffer.from(bytes);
  const c=conf();
  if(c?.vision?.enabled!==true||!c.vision.readers?.includes?.(a.id)||!Array.isArray(c.vision.readers))fail('此账号未启用图片识别，可粘贴已有文字',403);
  if(!documentKinds.includes(kind)||!bytes?.length||bytes.length>limits.image||!imageType(bytes)||imageType(bytes)!==mime)fail('仅支持 4 MB 内的 JPG、PNG 或 WebP 图片');
  checkQuota('image:'+a.id,8);
  await assertWritable(db);
  const hash=digest(bytes),key='vision:'+a.id+':'+kind+':'+hash;
  if(flights.has(key))return flights.get(key);
  const perform=async()=>{
   let text;
   try{
    const bearer=await token(c,'cloud-vision');
    const result=await json(await request('https://vision.googleapis.com/v1/images:annotate',{method:'POST',
     headers:{Authorization:'Bearer '+bearer,'Content-Type':'application/json'},
     body:JSON.stringify({requests:[{image:{content:bytes.toString('base64')},features:[{type:'DOCUMENT_TEXT_DETECTION'}]}]})}),6*1024*1024);
    const response=result.responses?.[0];
    text=response?.fullTextAnnotation?.text;
    if(result.error||response?.error||typeof text!=='string'||!text.trim()||text.length>48000)throw Error('invalid recognition');
   }catch{
    await record('vision',kind,'',hash,'failed',a);
    fail('本次未获取可用文字，请检查图片和 Vision 授权，或直接粘贴单据文字',503);
   }
   await activeActor(db,a);
   if(!conf().vision?.readers?.includes(a.id)||conf().vision?.enabled!==true)fail('识别权限已变更',403);
   await record('vision',kind,'',hash,'ready',a);
   return {text,...extractDocument(kind,text),at:time()};
  };
  const pending=perform();flights.set(key,pending);
  try{return await pending}finally{flights.delete(key)}
 }
 // The file ID and exact destination are bound server-side. Clients supply only a short alias.
 const stamp=r=>digest(JSON.stringify([r.key,r.fileId,r.target]));
 async function pull(c,r,a){
  const id=stamp(r);
  if(flights.has(id))return flights.get(id);
  const read=async()=>{
   await assertWritable(db);
   const cached=snapshots.get(id);
   let file;
   try{
    const headers={Authorization:'Bearer '+await token(c,'drive.readonly')};
    const base='https://www.googleapis.com/drive/v3/files/'+r.fileId;
    const meta=async()=>json(await request(base+'?supportsAllDrives=true&fields=id%2CmimeType%2Cversion%2Csize%2Ctrashed%2CmodifiedTime%2Ccapabilities%28canDownload%29',{headers}));
    const m=await meta(),ext=formats[m.mimeType];
    if(m.id!==r.fileId||!Object.hasOwn(formats,m.mimeType)||!m.version||m.trashed!==false||m.capabilities?.canDownload!==true||Number(m.size)>limits.report)throw Error();
    if(cached&&cached.version===String(m.version))file=cached;
    else{
     const url=m.mimeType==='application/vnd.google-apps.spreadsheet'?base+'/export?mimeType='+encodeURIComponent(XLSX):base+'?alt=media&supportsAllDrives=true';
     const bytes=await body(await request(url,{headers}),limits.report);
     if(!bytes.length||ext==='xlsx'&&bytes.readUInt16LE(0)!==0x4b50||ext==='xls'&&bytes.readUInt16BE(0)!==0xd0cf||
        ext==='csv'&&/^\s*<(?:!doctype|html)/i.test(bytes.toString('utf8',0,200)))throw Error();
     const m2=await meta();
     if(m2.id!==m.id||m2.version!==m.version||m2.trashed!==false||!m2.capabilities?.canDownload)throw Error();
     file={version:String(m.version),bytes,ext,hash:digest(bytes),modifiedAt:m.modifiedTime};
    }
   }catch{
    snapshots.delete(id);
    await record('drive',id,'','','failed',a);
    fail('共享表读取失败，请核对只读权限、格式和版本。未沿用上次文件',503);
   }
   const previous=await latest('drive',id);
   if(a||previous?.status!=='ready'||previous?.version!==file.version||Date.parse(previous.checked_at)<now()-6*3600000)
     await record('drive',id,file.version,file.hash,'ready',a);
   snapshots.delete(id);
   if(snapshots.size>=6)snapshots.delete(snapshots.keys().next().value);
   snapshots.set(id,file);
   return file;
  };
  const pending=read();flights.set(id,pending);
  try{return await pending}finally{flights.delete(id)}
 }
 async function allowed(c,a){
  const reports=mappings(c);
  const costAllowed=reports.some(r=>r.target==='costTicket'&&r.readers.includes(a.id))&&['供应链','财务'].includes(a.role)&&
    Boolean(await db.prepare('SELECT 1 FROM cost_access WHERE user_id=? AND can_read=1 AND can_write=1').bind(a.id).first());
  return reports.filter(r=>visible(r,a,costAllowed));
 }
 async function report(a,key,target){
  await activeActor(db,a);checkQuota('report:'+a.id,20);
  const find=async c=>(await allowed(c,a)).find(r=>r.key===key&&r.target===target);
  const c=conf(),r=await find(c);
  if(!r)fail('未授权此报表或导入用途不符',403);
  const file=await pull(c,r,a);
  await activeActor(db,a);
  const current=await find(conf());
  if(!current||stamp(current)!==stamp(r))fail('报表授权已变化，请重新选择',403);
  return file;
 }
 async function list(a){
  await activeActor(db,a);
  const admin=a.role==='管理员';
  let storage='disabled';
  if(admin)try{materialConfig(env);storage=env.MATERIALS_S3_ENDPOINT.endsWith('.r2.cloudflarestorage.com')?'R2':'S3'}catch{/* 未配置 */}
  const c=conf();
  const reports=await Promise.all((await allowed(c,a)).map(async r=>{
   const last=await latest('drive',stamp(r));
   return {key:r.key,target:r.target,label:r.label,last};
  }));
  return {reports,vision:c.vision?.enabled===true&&Array.isArray(c.vision.readers)&&c.vision.readers.includes(a.id),
    storage:admin?storage:undefined,probe:admin?await latest('storage','materials'):undefined};
 }
 async function probe(a){
  await activeActor(db,a);
  if(a.role!=='管理员')fail('仅管理员可以检查存储',403);
  await assertWritable(db);checkQuota('storage:'+a.id,5);
  try{await probeMaterialBucket(env,fetcher)}
  catch{await record('storage','materials','','','failed',a);fail('未通过只读检查，请核对私有桶地址、凭据和读权限',503)}
  await record('storage','materials','','','ready',a);
  return {ok:true,at:time()};
 }
 let running=false;
 async function tick(){
  if(running)return;
  running=true;
  try{
   const c=conf();if(c.drive?.automatic!==true)return;
   const reports=mappings(c);
   for(const r of reports){
    try{await pull(c,r,null)}catch{console.warn('共享表读取未完成',r.key)}
   }
  }finally{running=false}
 }
 return {list,report,vision,probe,tick};
}
