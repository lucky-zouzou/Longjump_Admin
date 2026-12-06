import {REQUIRED_MONTHLY_SCOPES} from './rules.mjs';
import {financeRows as rows,assertFinanceOpen,financeClock,financeGuardSql} from './finance-periods.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {date,fail,text} from './cost-profit-model.mjs';
const unique=rs=>[...new Map(rs.map(r=>[r.site+'|'+r.channel,{site:r.site,channel:r.channel}])).values()];
export async function directoryContext(db,to,from=to){
 const [versions,shops,daily,settings]=await Promise.all([
  rows(db,'SELECT * FROM business_directory_versions WHERE effective_date<=? ORDER BY effective_date DESC,revision DESC',[to]),
  rows(db,'SELECT * FROM qianyi_shops'),rows(db,"SELECT scope,(SELECT json_group_array(json_object('site',json_extract(j.value,'$.site'),'channel',json_extract(j.value,'$.channel'))) FROM json_each(payload_json) j) payload_json FROM qianyi_snapshots WHERE kind='daily' AND scope BETWEEN ? AND ? ORDER BY scope",[from,to]),
  db.prepare('SELECT * FROM qianyi_settings WHERE id=1').first()]);
 return {versions:versions.map(v=>({...v,shops:JSON.parse(v.payload_json)})),shops,daily:new Map(daily.map(d=>[d.scope,JSON.parse(d.payload_json)])),settings};
}
export function directoryAt(c,day){
 const v=c.versions.find(v=>v.effective_date<=day);
 if(v)return {verified:true,version:v.revision,shops:v.shops.filter(s=>s.operating),scopes:unique(v.shops.filter(s=>s.operating))};
 // Dated ERP observations preserve old scope; legacy accounts do not create new reporting obligations.
 if(c.settings?.import_enabled&&c.settings.start_date&&day>=c.settings.start_date){
  const observed=c.daily.get(day),shops=c.shops.filter(s=>s.active);
  return {verified:false,version:0,shops,scopes:observed?unique(observed):unique(shops),basis:'千易在用范围，业务名单待核定'};
 }
 return {verified:false,version:0,shops:[],scopes:REQUIRED_MONTHLY_SCOPES,basis:'历史五国双平台范围'};
}
export async function businessScopes(db,from,to=from){
 const c=await directoryContext(db,to,from),all=[];
 for(let t=Date.parse(from);t<=Date.parse(to);t+=86400000)all.push(...directoryAt(c,new Date(t).toISOString().slice(0,10)).scopes);
 return unique(all);
}
// Reporting obligations follow each country's last complete local day.
export async function businessDailyScopes(db,windows){
 if(!windows.length)return [];
 const days=windows.map(w=>w.end).sort(),c=await directoryContext(db,days.at(-1),days[0]);
 return unique(windows.flatMap(w=>directoryAt(c,w.end).scopes.filter(s=>s.site===w.site)));
}
export async function saveBusinessDirectory(db,a,p){
 await assertWritable(db);if(a.role!=='管理员')fail('仅管理员可核定在营店铺',403);
 const effective=date(p.effectiveDate),fv=await financeClock(db);await assertFinanceOpen(db,effective);
 const latest=await db.prepare('SELECT MAX(revision) version FROM business_directory_versions').first();
 if(Number(p.version)!==(latest.version||0))fail('店铺目录版本已变化',409);
 const clock=await db.prepare("SELECT version FROM operator_workspace_clock WHERE id='global'").first();
 const shops=await rows(db,'SELECT * FROM qianyi_shops'),users=await rows(db,"SELECT id FROM users WHERE active=1 AND role='运营'");
 if(!Array.isArray(p.shops)||!p.shops.length||p.shops.length>500||new Set(p.shops.map(s=>s.id)).size!==p.shops.length)fail('请逐店核定启停与负责人');
 if(shops.filter(s=>s.active).some(s=>!p.shops.some(r=>r.id===s.id)))fail('请对所有千易在用店铺逐项核定，不能默默遗漏');
 const chosen=p.shops.map(r=>{const s=shops.find(s=>s.id===r.id);if(!s||typeof r.operating!=='boolean'||r.operating&&(!s.active||!users.some(u=>u.id===r.ownerId)))fail('运营店铺须为千易在用店铺且指定有效运营负责人');return {id:s.id,name:s.name,site:s.site,channel:s.channel,operating:r.operating,ownerId:r.operating?r.ownerId:null};});
 const evidence=text(p.evidence,'店铺启停及归属依据',1000),now=new Date().toISOString();
 const fg=financeGuardSql(fv);
 await atomicBatch(db,[guardStatement(db,a,'business.directory',fg.sql+" AND (SELECT COALESCE(MAX(revision),0) FROM business_directory_versions)=? AND (SELECT version FROM operator_workspace_clock WHERE id='global')=? AND EXISTS(SELECT 1 FROM users WHERE id=? AND role='管理员' AND active=1)",[...fg.args,latest.version||0,clock.version,a.id]),db.prepare('INSERT INTO business_directory_versions VALUES(?,?,?,?,?,?,?)').bind(crypto.randomUUID(),(latest.version||0)+1,effective,JSON.stringify(chosen),evidence,a.id,now)]);
 return {ok:true};
}
