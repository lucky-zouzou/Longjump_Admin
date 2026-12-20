import {readFileSync,statSync,realpathSync} from 'node:fs';
import {isAbsolute,resolve,sep} from 'node:path';
import {feedKind,FeedError} from '../lib/finance-feed-format.mjs';
import {ingestSync,requireFeedAccess} from '../lib/finance-feeds.mjs';
import {assertWritable} from '../lib/atomic.mjs';
import {pullAds} from './finance-ads-source.mjs';

function readLocal(file,max){
  if(!isAbsolute(file))throw new Error('absolute file required');
  const name=realpathSync(file),s=statSync(name);
  if(!s.isFile()||s.size>max||['public','dist','dist-node'].some(d=>name.startsWith(resolve(d)+sep)))throw new Error('private file required');
  return JSON.parse(readFileSync(name,'utf8'));
}
function configuration(){
  const file=process.env.LOONGJUMP_FINANCE_FEEDS_FILE;
  if(!file)return {};
  return readLocal(file,256*1024);
}
function sources(config,kind){
  const list=(config[kind]||[]).filter(x=>x.enabled===true);
  if(list.length>50||list.some(x=>typeof x.accountId!=='string'||!x.accountId.trim()||x.accountId.length>120||x.accountId!==x.accountId.trim())||
     new Set(list.map(x=>x.accountId)).size!==list.length||
     kind==='ads'&&new Set(list.map(x=>x.shopId)).size!==list.length)throw new Error('Invalid feed bindings');
  return list;
}
function bankAccounts(config){
  const accounts=config.bankAccounts||[];
  if(!Array.isArray(accounts)||accounts.some(x=>typeof x!=='string'||!x.trim()||x.length>120||x!==x.trim()))throw new Error('Invalid accounts');
  return [...new Set([...accounts,...sources(config,'bank').map(x=>x.accountId)])];
}
// An optional local export from an authorized bank/merchant connector. Never treat a payment
// initiation, a debit or a partially downloaded page as a settled incoming statement.
export function readStatement(kind,source,now){
  const statement=readLocal(source.statementFile,1024*1024);
  if(statement.kind!==kind||statement.accountId!==source.accountId||statement.complete!==true||
    !Array.isArray(statement.rows)||statement.rows.length!==statement.count||statement.count>500||
    !Number.isFinite(Date.parse(statement.asOf))||Date.parse(statement.asOf)>now+300000||now-Date.parse(statement.asOf)>48*3600000)
    throw new Error('Invalid or stale statement');
  return statement.rows.map(r=>{
    if(r.accountId!==source.accountId||r.status!=='settled'||!r.externalId||
        (kind==='bank'&&r.direction!=='credit')||(kind==='ksher'&&
          (!['collection','conversion','transfer'].includes(r.transaction)||r.transaction==='collection'&&r.direction!=='credit')))
      throw new Error('Check statement row');
    return r;
  });
}
export function createFeedSync(db,{getConfig=configuration,fetcher=fetch,now=Date.now}={}){
  const running=new Set();
  function resolveSettings(kind){
    feedKind(kind);
    try{
      const config=getConfig(),list=sources(config,kind);
      return {list,options:{enabled:list.length>0,automatic:list.length>0&&config.automatic===true,
        bankAccounts:kind==='bank'?bankAccounts(config):[],running:running.has(kind)}};
    }catch{throw new FeedError('对账配置无效，请管理员检查服务端文件和账户映射',503)}
  }
  const settings=kind=>resolveSettings(kind).options;
  async function sync(kind,actor){
    feedKind(kind);
    if(actor)await requireFeedAccess(db,actor);
    await assertWritable(db);
    if(running.has(kind))throw new FeedError('本来源正在读取，请稍后刷新',409);
    const {list,options:settingsForKind}=resolveSettings(kind);
    if(!settingsForKind.enabled||!actor&&!settingsForKind.automatic)throw new FeedError('此来源尚未开启读取',409);
    running.add(kind);
    const at=now(),summary={sources:0,added:0,duplicate:0,empty:0,missingDays:0,conflict:0,failed:0,issues:[]};
    try{
      for(const source of list){
        summary.sources++;
        // Keep actionable identifiers, never raw network errors, statement paths or credentials.
        const issue=message=>summary.issues.push({accountId:source.accountId,message});
        try{
          // Re-fetch complete days to catch delays. A corrected report is flagged, never silently overwritten.
          const day=n=>new Date(at+(7-24*n)*3600000).toISOString().slice(0,10);
          const rows=kind==='ads'?await pullAds(source,{from:day(3),to:day(1),fetcher}):readStatement(kind,source,at);
          if(kind==='ads'){
            const missing=[day(3),day(2),day(1)].filter(d=>!rows.some(r=>r.date===d));
            summary.missingDays+=missing.length;
            if(missing.length)issue('未返回 '+missing.join('、')+'，请核对广告报表');
          }else if(!rows.length)issue('本次账单无已结算流水');
          if(!rows.length){summary.empty++;continue}
          if(actor)await requireFeedAccess(db,actor);
          const result=await ingestSync(db,kind,rows);
          summary.added+=result.summary.added;
          summary.duplicate+=result.summary.duplicate;
        }catch(err){
          if(err instanceof FeedError&&err.status===409){
            summary.conflict++;
            issue('该账户本批未导入，请核对原流水或映射。可使用文件预览定位冲突行');
          }else{
            summary.failed++;
            issue(kind==='ads'?'请核对授权、店铺绑定及广告报表完整性':'请核对账单文件、生成时间、账户及已结算状态');
          }
        }
      }
      const status=summary.failed?'failed':summary.conflict?'conflict':summary.empty||summary.missingDays?'empty':'ok';
      await db.prepare('INSERT INTO finance_feed_runs VALUES(?,?,?,?,?,?)').bind(
        crypto.randomUUID(),kind,actor?.id||null,new Date(at).toISOString(),status,JSON.stringify(summary)).run();
      return {status,...summary};
    }finally{running.delete(kind)}
  }
  async function tick(){
    for(const kind of ['ads','bank','ksher']){
      try{
        if(!settings(kind).automatic)continue;
        const last=await db.prepare('SELECT created_at,status FROM finance_feed_runs WHERE kind=? ORDER BY created_at DESC LIMIT 1').bind(kind).first();
        if(last&&now()-Date.parse(last.created_at)<(last.status==='ok'&&kind==='ads'?6:1)*3600000)continue;
        await sync(kind,null);
      }catch{console.warn('流水读取暂不可用，请检查对账配置与系统状态',kind)}
    }
  }
  return {settings,sync,tick};
}
export function startFeedMonitor(sync){
  if(!process.env.LOONGJUMP_FINANCE_FEEDS_FILE)return {stop(){}};
  const initial=setTimeout(()=>sync.tick(),45000),timer=setInterval(()=>sync.tick(),15*60000);
  initial.unref();timer.unref();
  return {stop(){clearTimeout(initial);clearInterval(timer)}};
}
