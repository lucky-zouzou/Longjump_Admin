// Read-only production evidence. Never emit credentials or business amounts.
import {DatabaseSync} from 'node:sqlite';
import {resolve} from 'node:path';
import {readEmployeeModelConfig} from '../server/employee-model-config.mjs';
import {employeeConnection} from '../lib/employee-model.mjs';
import {materialConfig} from '../lib/material-storage.mjs';
import {readOperatingFinance} from '../lib/operating-finance.mjs';
import {withReadSnapshot} from './sqlite-read-snapshot.mjs';
const sql=new DatabaseSync(resolve(process.env.LOONGJUMP_DATA_DIR||'./data','business.sqlite'),{readOnly:true});
class Statement{constructor(query,args=[]){this.query=query;this.args=args;}bind(...args){return new Statement(this.query,args);}async first(){return sql.prepare(this.query).get(...this.args)||null;}async all(){return {results:sql.prepare(this.query).all(...this.args)};}}
const db={prepare:query=>new Statement(query)};
try{
 const result=await withReadSnapshot(sql,async()=>{
 const started=Date.now(),actor=sql.prepare("SELECT id,name,role FROM users WHERE active=1 AND role='管理员' ORDER BY id LIMIT 1").get();
 if(!actor)throw Error('Missing active administrator for read-only release verification');
 const yesterday=new Date(Date.now()+8*3600000-86400000).toISOString().slice(0,10),report=await readOperatingFinance(db,actor,{month:yesterday.slice(0,7),to:yesterday});
 let storage=false;try{materialConfig(process.env);storage=true;}catch{/* Unconfigured private storage remains unavailable. */}
 return {release:process.env.LOONGJUMP_RELEASE||'local',checkedAt:new Date().toISOString(),operatingFinance:{shops:report.rows.length,estimatedComplete:report.summary.estimate.complete,actualComplete:report.summary.actual.complete,readMs:Date.now()-started},employeeAssistant:employeeConnection(readEmployeeModelConfig()),materials:{enabled:process.env.MATERIALS_ENABLED==='1',configured:storage},feishuRemindersEnabled:!!sql.prepare("SELECT enabled FROM feishu_reminder_settings WHERE id='global'").get()?.enabled,agentsEnabled:!!sql.prepare("SELECT enabled FROM agent_pilot_settings WHERE id='indonesia-tiktok'").get()?.enabled,qianyi:sql.prepare('SELECT sync_enabled,import_enabled FROM qianyi_settings WHERE id=1').get()};
 });
 console.log(JSON.stringify(result));
}finally{sql.close();}
