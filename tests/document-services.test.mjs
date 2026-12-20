import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixture} from './fixtures.mjs';
import {extractDocument} from '../lib/document-fields.mjs';
import {createDocuments,readR2Settings} from '../server/document-services.mjs';

test('六类单据识别区分银行流水、票据、物流、采购、批次与退货凭证',()=>{
 const rows=[
  ['payment','Nominal: Rp 1.500.000,00\nNo. Referensi: 00123\nTanggal: 18/12/2026',{amount:'1500000.00',currency:'IDR',reference:'00123',businessDate:'2026-12-18'}],
  ['invoice','销售方名称：甲公司\n价税合计（小写） ￥1,230.02\n开票日期 2026年2月3日\n发票号码\n00012',{vendor:'甲公司',amount:'1230.02',currency:'CNY',businessDate:'2026-02-03',sourceReference:'00012'}],
  ['shipping','Kurir J&T\nNo. Resi: 00034\nPenerima: Eka\nAmount: USD 400',{carrier:'J&T',trackingNo:'00034',recipient:'Eka'}],
  ['purchase','PO Number: 0001\nSKU: BAG-01\nQty: 3 pcs\nTotal CNY 500',{sourceReference:'0001',sku:'BAG-01',qty:'3',amount:'500',currency:'CNY'}],
  ['receipt','入库单号：RK01\nSKU: BAG-02\n实收数量：5 件\n批次：0004',{proofRef:'RK01',sku:'BAG-02',qty:'5',batchNo:'0004'}],
  ['returns','No. Retur: RT001\nNo. Baris: 2\nPelanggan: Toko Solo\nSKU: AA\nJumlah barang: 2\nAlasan retur: rusak',{proofRef:'RT001',proofLine:'2',customer:'Toko Solo',sku:'AA',qty:'2',reason:'rusak'}]
 ];
 for(const [kind,raw,values] of rows)assert.deepEqual(extractDocument(kind,raw),{values,uncertain:[]},kind);
});
test('重复字段冲突、不明千分位、负数和不存在的日期不能当成可用值',()=>{
 for(const raw of ['1.000','Rp -30','IDR 500.40','CNY 1,002,11','0','Rp 1.1.2'])assert.deepEqual(extractDocument('payment','金额 '+raw).uncertain,['amount']);
 const v=extractDocument('payment','金额 Rp 1.000\n金额 USD 1\n流水号 001\n流水号 002\n日期 2026-02-29');
 assert.deepEqual(v.values,{});
 assert.deepEqual(v.uncertain.sort(),['amount','businessDate','currency','reference']);
 assert.deepEqual(extractDocument('returns','数量 2.8\nSKU: A\nSKU: B').values,{});
 assert.throws(()=>extractDocument('other','sku: a'));
});

const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
const account={client_email:'test@example.test',private_key:privateKey};
const png=Buffer.from('89504e470d0a1a0a0000','hex');
function setup(t,env={}){
 const f=fixture();
 t.after(()=>f.sqlite.close());
 const r={key:'file',target:'bank',readers:[f.users.finance.id,f.users.sales.id],fileId:'file_123',label:'银行'};
 const config={drive:{enabled:true,reports:[r],automatic:true},vision:{enabled:true,readers:[f.users.finance.id]}};
 const calls=[],state={version:'1',mimeType:'text/csv',download:true,text:'交易编号 0001\n金额 Rp 1.000',csv:'ref,amount\n0001,1000',changed:false};
 const fetcher=async(url,options)=>{
  url=String(url);calls.push({url,options});
  if(url.startsWith('https://oauth2.googleapis.com/'))return Response.json({access_token:'FAKE_TOKEN',expires_in:3600});
  if(url.startsWith('https://vision.googleapis.com/'))return Response.json({responses:[{fullTextAnnotation:{text:state.text}}]});
  if(url.includes('r2.cloudflarestorage.com'))return new Response(null,{status:state.download?200:403});
  if(!url.startsWith('https://www.googleapis.com/drive/v3/files/'))throw Error('unexpected URL');
  if(url.includes('alt=media')||url.includes('/export?')){
   if(state.changed)state.version='2';
   state.onDownload?.();
   return new Response(state.csv);
  }
  return Response.json({id:r.fileId,version:state.version,mimeType:state.mimeType,trashed:false,capabilities:{canDownload:state.download},modifiedTime:'2026-12-10T09:00:00Z'});
 };
 const service=createDocuments(f.db,env,{getConfig:()=>config,getIdentity:()=>account,fetcher});
 const events=()=>f.sqlite.prepare('SELECT * FROM document_sync_events').all();
 return {service,calls,state,config,r,events,...f};
}
test('Vision 需授权和正确文件类型，同一张并发共享，文本与访问密钥不入日志',async t=>{
 const {service,users,events,calls,state}=setup(t);
 const read=(u=users.finance,b=png)=>service.vision(u,'payment',b,'image/png');
 await assert.rejects(read(users.sales),{status:403});
 await assert.rejects(read(users.finance,Buffer.from('x')),{status:400});
 await assert.rejects(read(users.finance,Buffer.alloc(4194305)),{status:400});
 assert.equal(calls.length,0);
 const [a,b]=await Promise.all([read(),read()]);
 assert.deepEqual(a,b);assert.equal(a.values.amount,'1000');
 assert.equal(calls.length,2);
 assert.equal(calls[1].options.headers.Authorization,'Bearer FAKE_TOKEN');
 assert.equal(JSON.parse(calls[1].options.body).requests[0].features[0].type,'DOCUMENT_TEXT_DETECTION');
 state.text='';await assert.rejects(read(),{status:503});
 assert.deepEqual(events().map(x=>x.status),['ready','failed']);
 assert.doesNotMatch(JSON.stringify(events()),/FAKE_TOKEN|交易编号|BEGIN PRIVATE/);
 for(let i=0;i<5;i++)await assert.rejects(read(),{status:503});
 await assert.rejects(read(),{status:429});
});

test('Drive 按账号、角色、国家、平台和表单隔离，禁止越权读取',async t=>{
 const {service,users,calls,r,sqlite,state}=setup(t);
 const reports=async u=>(await service.list(u)).reports;
 assert.equal((await reports(users.sales)).length,0);
 assert.equal((await reports(users.finance)).length,1);
 assert.equal((await reports(users.admin)).length,1);
 await assert.rejects(service.report(users.sales,'file','bank'),{status:403});
 await assert.rejects(service.report(users.finance,'file','ksher'),{status:403});
 Object.assign(r,{target:'sales',site:'印尼',channel:'TikTok',readers:[users.indonesia.id,users.malaysia.id]});
 assert.equal((await reports(users.indonesia)).length,1);
 assert.equal((await reports(users.malaysia)).length,0);
 await assert.rejects(reports({...users.indonesia,channel:'Shopee'}),{status:403});
 Object.assign(r,{target:'costTicket',readers:[users.finance.id,users.supply.id]});
 assert.equal((await reports(users.supply)).length,0);
 assert.equal((await reports(users.finance)).length,0);
 sqlite.prepare('INSERT OR REPLACE INTO cost_access VALUES(?,1,1,0)').run(users.supply.id);
 assert.equal((await reports(users.supply)).length,1);
 state.onDownload=()=>sqlite.prepare('UPDATE cost_access SET can_write=0 WHERE user_id=?').run(users.supply.id);
 await assert.rejects(service.report(users.supply,'file','costTicket'),{status:403});
 calls.length=0;
 sqlite.prepare('UPDATE users SET active=0 WHERE id=?').run(users.indonesia.id);
 await assert.rejects(service.report(users.indonesia,'file','sales'),{status:403});
 assert.equal(calls.length,0);
});
test('Drive 定时检查、版本缓存、重新读取和撤销下载，同步不产生财务登记',async t=>{
 const {service,users,calls,state,events,sqlite}=setup(t);
 const read=()=>service.report(users.finance,'file','bank');
 await Promise.all([service.tick(),service.tick()]);
 assert.equal(events().length,1);
 const f=await read();
 assert.equal(f.bytes.toString(),state.csv);
 assert.equal(f.hash,createHash('sha256').update(state.csv).digest('hex'));
 assert.equal(calls.filter(c=>c.url.includes('alt=media')).length,1);
 assert.equal(calls.filter(c=>c.url.includes('fields=')).length,3);
 state.version='2';state.csv='ref,amount\n0002,300';
 assert.equal((await read()).bytes.toString(),state.csv);
 state.download=false;
 await assert.rejects(read(),{status:503});
 assert.equal((await service.list(users.finance)).reports[0].last.status,'failed');
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM wholesale_bank_receipts').get().n,0);
 assert.doesNotMatch(JSON.stringify(events()),/file_123|ref,amount|FAKE_TOKEN/);
});
test('下载期间版本变化、撤销可读人员或收到错误页面时拒绝使用文件',async t=>{
 const {service,users,state,r}=setup(t);
 const read=()=>service.report(users.finance,'file','bank');
 state.changed=true;
 await assert.rejects(read(),{status:503});
 state.changed=false;state.csv='<html>Unauthorized';
 await assert.rejects(read(),{status:503});
 state.csv='a,b\n1,2';state.onDownload=()=>{r.readers=[]};
 await assert.rejects(read(),{status:403});
});
test('原生 Google 表格按 XLSX 导出，未启用时无后台请求',async t=>{
 const {service,users,state,calls,config}=setup(t);
 config.drive.enabled=false;
 await service.tick();assert.equal(calls.length,0);
 config.drive.enabled=true;state.mimeType='application/vnd.google-apps.spreadsheet';state.csv='PK\x03\x04test';
 assert.equal((await service.report(users.finance,'file','bank')).ext,'xlsx');
 assert.ok(calls.some(c=>c.url.includes('/export?mimeType=application%2Fvnd.openxmlformats')));
});
test('R2 只允许管理员签名 HEAD 检查，失败不泄露配置或发写请求',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'lj-r2-')),file=join(dir,'settings.json');
 t.after(()=>{unlinkSync(file);rmdirSync(dir)});
 writeFileSync(file,JSON.stringify({enabled:true,accountId:'a'.repeat(32),accessKey:'demo',secretKey:'test-secret',bucket:'private-materials'}));
 const {service,users,calls,state}=setup(t,readR2Settings(file));
 await assert.rejects(service.probe(users.finance),{status:403});
 assert.equal(calls.length,0);
 assert.equal((await service.probe(users.admin)).ok,true);
 assert.equal(calls[0].options.method,'HEAD');
 assert.equal(new URL(calls[0].url).pathname,'/private-materials');
 assert.match(calls[0].url,/X-Amz-Signature=/);
 assert.doesNotMatch(calls[0].url,/test-secret/);
 state.download=false;await assert.rejects(service.probe(users.admin),{status:503});
 const info=await service.list(users.admin);
 assert.equal(info.storage,'R2');assert.equal(info.probe.status,'failed');
 assert.doesNotMatch(JSON.stringify(info),/test-secret|private-materials|file_123/);
 writeFileSync(file,'{"enabled":false}');
 assert.deepEqual(readR2Settings(file),{});
});
