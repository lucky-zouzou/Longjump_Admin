import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fixture} from './fixtures.mjs';
import {normalizeFeed,feedBook,readFeedFile} from '../lib/finance-feed-format.mjs';
import {readFinanceFeeds,financeFeedCounts,decideFeed,importFeeds} from '../lib/finance-feeds.mjs';
import {createFeedSync} from '../server/finance-feed-sync.mjs';
const row={accountId:'008',externalId:'00001',date:'2026-11-10',amount:'900',currency:'IDR',customerCode:'CC1'};
const get=(t)=>{
  const {db,users,sqlite}=fixture();
  t.after(()=>sqlite.close());
  const a=users.finance,save=(rows,options={})=>importFeeds(db,a,'bank',rows,{save:true,...options});
  const list=(status='pending')=>readFinanceFeeds(db,a,{kind:'bank',status});
  const decide=(x,action='ignored')=>decideFeed(db,a,{id:x.id,revision:x.revision,reason:'模拟原单差异核实',action});
  return {db,users,sqlite,a,save,list,decide};
};
test('流水模板可读，通用 CSV/Excel 保留前导零和准确日期，拒绝公式、支出和广告充值冒作消耗',()=>{
 const csv=Buffer.from('rekening,no referensi,tanggal,mata uang,kredit,kode pelanggan,d/k\n008,00001,2026-11-10,IDR,900,CC1,CR');
 const [one]=readFeedFile(XLSX,'bank',csv);
 assert.equal(one.externalId,'00001');assert.equal(normalizeFeed('bank',one).accountId,'008');
 assert.throws(()=>normalizeFeed('bank',{...one,direction:'DB'}),/收入/);
 assert.throws(()=>readFeedFile(XLSX,'ads',Buffer.from('广告账户ID,店铺ID,报表日期,币种,入账金额\n1,2,2026-11-10,MYR,100')),/实际消耗/);
 for(const fields of ['amount,status,debit','cpc_spend,status,debit','amount,direction,status','amount,direction,debit']){
   const csv=Buffer.from('accountId,externalId,date,currency,'+fields+'\n008,T-001,2026-11-10,IDR,5000,'+(fields.includes('direction')?'credit':'pending')+','+(fields.endsWith('status')?'pending':'5000'));
   assert.throws(()=>normalizeFeed('bank',readFeedFile(XLSX,'bank',csv)[0]));
 }
 assert.throws(()=>normalizeFeed('ksher',{...row,feeAmount:'0',direction:'debit'}));
 assert.throws(()=>normalizeFeed('ksher',{...row,transaction:'conversion',sourceAmount:'1000',feeAmount:'0',destinationId:'009'}));
 const book=feedBook(XLSX,'bank'),sheet=book.Sheets[book.SheetNames[0]];
 XLSX.utils.sheet_add_aoa(sheet,[['008','00001',new Date(2026,10,10),'IDR',900,'credit','CC1']],{origin:'A2'});
 const read=()=>readFeedFile(XLSX,'bank',XLSX.write(book,{bookType:'xlsx',type:'buffer'}));
 assert.deepEqual(normalizeFeed('bank',read()[0]),normalizeFeed('bank',row));
 sheet.B2={t:'n',v:1234567890123456};assert.throws(read,/文本格式/);
 sheet.B2={t:'n',v:123,f:'100+23'};assert.throws(read,/公式/);
 for(const key of ['accountId','externalId','date','currency','amount'])assert.throws(()=>normalizeFeed('bank',{...row,[key]:''}));
 for(const amount of ['0','-1','0.01','1e3','1,000','NaN','0.005'])assert.throws(()=>normalizeFeed('bank',{...row,amount}));
 assert.throws(()=>normalizeFeed('bank',{...row,date:'2026-02-30'}));
 assert.throws(()=>normalizeFeed('ksher',row),/手续费/);
 assert.throws(()=>normalizeFeed('ksher',{...row,sourceAmount:'900',feeAmount:'1'}),/原金额/);
});
test('开时归集旧模板可继续导入，换汇使用原币原额和人民币实收及手续费',()=>{
 const legacy='开时账户识别号,开时入账流水号,到账日期,币种,开时实收金额,原币手续费,归集申请编号,本次归集金额,到账凭据\nK1,0001,2026-11-10,IDR,990,10,REQ-1,1000,凭据001';
 const original=normalizeFeed('ksher',readFeedFile(XLSX,'ksher',Buffer.from(legacy))[0]);
 assert.equal(original.externalId,'0001');
 assert.equal(original.transaction,'collection');
 assert.equal(original.sourceAmount,'1000.00');
 const book=feedBook(XLSX,'ksher');
 XLSX.utils.sheet_add_aoa(book.Sheets[book.SheetNames[0]],[['K1','0002','2026-11-10','IDR',100,2,'',300000,'凭据002','','','conversion']],{origin:'A2'});
 const raw=XLSX.write(book,{bookType:'xlsx',type:'buffer'});
 const converted=normalizeFeed('ksher',readFeedFile(XLSX,'ksher',raw)[0]);
 assert.deepEqual([converted.transaction,converted.currency,converted.sourceAmount,converted.amount,converted.feeAmount],['conversion','IDR','300000.00','100.00','2.00']);
});
test('先预览，整批拦截冲突；重复文件不新增；更正须先排除并保留旧版',async t=>{
 const {a,save,list,decide,db,sqlite}=get(t);
 const preview=await importFeeds(db,a,'bank',[row,row],{});
 assert.equal(preview.summary.duplicate,1);assert.equal((await list()).total,0);
 await save([row]);assert.equal((await save([row])).summary.duplicate,1);
 const changed={...row,amount:'960'};
 await assert.rejects(()=>save([{...row,externalId:'extra'},changed]),/冲突/);
 const [original]=(await list()).items;assert.equal((await list()).total,1);
 await decide(original);
 const [ignored]=(await list('ignored')).items;
 await decide(ignored,'reopened');await assert.rejects(()=>decide(original),/刷新/);
 await decide((await list()).items[0]);await assert.rejects(()=>save([changed]),/冲突/);
 assert.equal((await save([changed],{replace:true})).summary.corrected,1);
 assert.equal((await list()).items[0].edition,2);
 assert.equal((await list('ignored')).total,0);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM finance_feed_entries').get().n,2);
 assert.throws(()=>sqlite.exec('DELETE FROM finance_feed_entries'),/immutable/);
 await assert.rejects(()=>decide(ignored,'reopened'),/刷新/);
});
test('范围财务与其他岗位不可读写，撤销权限和备份维护在写入时再次检查',async t=>{
 const {a,users,db,sqlite,save}=get(t);
 await save([row]);
 assert.deepEqual(await financeFeedCounts(db,a),{ads:0,bank:1,ksher:0});
 const scoped=()=>sqlite.prepare("INSERT INTO finance_access_modes VALUES(?,'scoped',?,'测试范围变更','2026-11-10')").run(a.id,users.admin.id);
 await assert.rejects(()=>importFeeds({prepare:q=>db.prepare(q),batch:ss=>{scoped();return db.batch(ss)}},a,'bank',[{...row,externalId:'00002'}],{save:true}));
 for(const user of [a,users.sales,users.supply,users.indonesia]){
   assert.equal(await financeFeedCounts(db,user),null);
   await assert.rejects(()=>readFinanceFeeds(db,user),{status:403});
   await assert.rejects(()=>importFeeds(db,user,'bank',[row],{save:true}),{status:403});
 }
 assert.equal((await financeFeedCounts(db,users.admin)).bank,1);
 sqlite.prepare("INSERT OR REPLACE INTO system_maintenance(id,mode,expires_at,updated_at) VALUES('global','backup','2099-01-01','2026-11-10')").run();
 await assert.rejects(()=>importFeeds(db,users.admin,'bank',[{...row,externalId:'00002'}],{save:true}),/维护|备份/);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM finance_feed_entries').get().n,1);
});
test('相同流水并发导入或并发提交只会成功一次',async t=>{
 const {save,list,decide,sqlite}=get(t);
 const results=await Promise.allSettled([save([row]),save([row])]);
 assert.ok(results.some(r=>r.status==='fulfilled'));assert.equal((await list()).total,1);
 const [entry]=(await list()).items;
 await Promise.allSettled([decide(entry),decide(entry)]);
 assert.equal((await list()).total,0);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM finance_feed_decisions').get().n,1);
});
test('读取服务端只读对账文件，缺页、错账、过期、待入账、支出和非正金额均不允许入库',async t=>{
 const {db,a,list,sqlite}=get(t);
 const dir=mkdtempSync(join(tmpdir(),'test-feeds-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'test.json'),config={automatic:false,bank:[{enabled:true,accountId:'008',statementFile:file}]};
 const service=createFeedSync(db,{getConfig:()=>config});
 const good={...row,direction:'credit',status:'settled'};
 const read=async(params={},rows=[good])=>{
   writeFileSync(file,JSON.stringify({kind:'bank',accountId:'008',count:1,complete:true,asOf:new Date().toISOString(),rows,...params}));
   return service.sync('bank',a);
 };
 for(const change of [{complete:false},{count:2},{accountId:'009'},{asOf:'1999-01-01'}])assert.equal((await read(change)).failed,1);
 for(const change of [{direction:'debit'},{status:'pending'},{accountId:'009'},{amount:'-33'}])assert.equal((await read({},[{...good,...change}])).failed,1);
 assert.equal((await list()).total,0);
 assert.equal((await read()).added,1);
 assert.equal((await read()).duplicate,1);
 config.bankAccounts=[' '];
 assert.throws(()=>service.settings('bank'),{status:503});
 assert.equal(service.settings('ksher').enabled,false);
 assert.equal((await list()).total,1);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM wholesale_bank_receipts').get().n,0);
 assert.doesNotMatch(JSON.stringify((await list()).last),/test\.json/);
});
test('排除广告错误映射后可更正，但不能恢复已冲突的旧映射',async t=>{
 const {db,a,decide}=get(t);
 const feed={accountId:'ads01',shopId:'42',currency:'IDR',amount:'1500',date:'2026-11-10'};
 const add=x=>importFeeds(db,a,'ads',[x],{save:true});
 await add(feed);
 const list=async status=>(await readFinanceFeeds(db,a,{kind:'ads',status})).items;
 await decide((await list('pending'))[0]);
 await add({...feed,date:'2026-11-11',shopId:'43'});
 const [ignored]=await list('ignored');
 await assert.rejects(()=>decide(ignored,'reopened'),{status:409});
 await assert.rejects(()=>add({...feed,date:'2026-11-12'}),{status:409});
 assert.equal((await list('pending')).length,1);
});
