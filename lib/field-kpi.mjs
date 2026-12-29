import {assertWritable, atomicBatch, guardStatement} from './atomic.mjs';
import {FieldError, fieldToday} from './field-sales.mjs';
import {scoreKpi, normalizeContact, validProof} from './field-kpi-score.mjs';
import {kpiSources} from './field-kpi-sources.mjs';

const fail = (message, status=400) => { throw new FieldError(message, status); };
const changed = () => fail('数据已更新，请刷新后核对 / Data berubah, muat ulang',409);
const rows = async (db,sql,...args) => (await db.prepare(sql).bind(...args).all()).results;
function check(value, max=160, min=0) {
  const s=value??'';
  if(typeof s!=='string' || s.trim().length<min || s.length>max) fail('请核对必填项和字数 / Periksa isian dan panjang teks');
  return s.trim();
}
function scope(actor,month,id) {
  if(!actor || actor.active===false || !(actor.role==='管理员' || (actor.role==='销售' && actor.site==='印尼' && (!id || id===actor.id))))
    fail('无权访问该销售绩效 / Akses KPI ditolak',403);
  if(typeof month!=='string'||!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)||month>fieldToday().slice(0,7))
    fail('请选择当前或过去月份 / Pilih bulan ini atau sebelumnya');
  return actor.role==='销售'?actor.id:check(id);
}

const unpack = r => r ? {...JSON.parse(r.payload_json),key:r.entry_key,version:r.version,review:r.review,
  reason:r.reason,updatedAt:r.updated_at} : {version:0,review:'',reason:''};
const selectRows = (db,month,id) => rows(db,`SELECT * FROM field_kpi_entries
  WHERE month=? AND sales_user_id=? ORDER BY kind,entry_key,period`,month,id);
const revision = entries => entries.reduce((sum,r)=>sum+r.version,0);
const sameEntry = (kind,key,period=0) => row => row.kind===kind && row.entry_key===key && row.period===period;
const emptyPayment={amount:null,proof:'',note:''};

// Use a single roster for both periods. Reassignment changes future rosters,
// never the previous seller's submitted data or the denominator of a frozen month.
async function rosterFor(db,month,id,entries,customers) {
  const roster=unpack(entries.find(r=>r.kind==='roster'));
  const reserved=new Set((await rows(db,`SELECT json_extract(s.value,'$.id') AS customer
    FROM field_kpi_entries e, json_each(e.payload_json,'$.stores') s
    WHERE e.month=? AND e.kind='roster' AND e.sales_user_id<>?`,month,id)).map(r=>r.customer));
  const options=new Map(customers.filter(c=>!reserved.has(c.id)).map(c=>[c.id,c]));
  for(const snapshot of roster.stores||[]){
    if(!options.has(snapshot.id))options.set(snapshot.id,{...snapshot,receipts:[null,null]});
  }
  const chosen=new Set((roster.stores||customers).map(c=>c.id));
  const locked=new Set(entries.filter(r=>r.kind==='payment').map(r=>r.entry_key));
  const rosterOptions=[...options.values()].map(({id,code,name,contact})=>({
    id,code,name,contact,selected:chosen.has(id),locked:locked.has(id)
  }));
  return {accounts:[...options.values()].filter(c=>chosen.has(c.id)),rosterOptions,rosterVersion:roster.version,reserved};
}
const storeSnapshot=({id,code,name,contact})=>({id,code,name,contact});
async function calculate(db,month,id,entries,includeOptions=false) {
  const {days:sourceDays,customers}=await kpiSources(db,id,month);
  const daily=new Map(entries.filter(r=>r.kind==='daily').map(r=>[r.entry_key,unpack(r)]));
  const days=sourceDays.map(day=>{
    const report=daily.get(day.date);
    const conflict=report && day.leave && report.attendance!==day.leave;
    return {...day,attendance:'',report:'',summary:'',proof:'',submittedOn:'',...(report||unpack()),
      ...(conflict?{review:'rejected',reason:'已批假别有变动，请重新提交 / Cuti berubah, kirim ulang'}:{})};
  });
  const contacts=entries.filter(r=>r.kind==='contact').map(unpack);
  const leads=entries.filter(r=>r.kind==='lead').map(unpack).sort((a,b)=>b.date.localeCompare(a.date));
  const weight=unpack(entries.find(r=>r.kind==='weight'));
  const paymentWeight=weight.paymentWeight??20;
  const {accounts,rosterOptions,rosterVersion}=await rosterFor(db,month,id,entries,customers);
  const paid=new Map(entries.filter(r=>r.kind==='payment').map(r=>[r.period+':'+r.entry_key,unpack(r)]));
  const stores=accounts.map(c=>({...c,periods:[1,2].map(n=>paid.get(n+':'+c.id)||{...emptyPayment,...unpack()})}));
  const score=scoreKpi({month,days,contacts,leads,stores,paymentWeight});
  const pendingVisits=days.reduce((sum,d)=>sum+d.pending,0);
  if(pendingVisits){score.total=null;score.grade=null;}
  return {days,contacts,leads,stores,paymentWeight,weightVersion:weight.version,score,pendingVisits,
    rosterVersion,...(includeOptions?{rosterOptions}:{})};
}

export async function readKpi(db,actor,month=fieldToday().slice(0,7),salesUserId='') {
  const target=scope(actor,month,salesUserId);
  const admin=actor.role==='管理员';
  const team=await rows(db,`SELECT u.id,u.name,u.active,
      COUNT(CASE WHEN e.review='pending' THEN 1 END) AS pending,
      COUNT(CASE WHEN e.review='rejected' THEN 1 END) AS rejected,
      MAX(CASE WHEN e.kind='result' AND e.review='approved' THEN json_extract(e.payload_json,'$.score.grade') END) AS grade,
      MAX(CASE WHEN e.kind='result' AND e.review='approved' THEN json_extract(e.payload_json,'$.score.total') END) AS total
    FROM users u LEFT JOIN field_kpi_entries e ON u.id=e.sales_user_id AND e.month=?
    WHERE u.role='销售' AND u.site='印尼' AND (u.active=1 OR e.id IS NOT NULL)
    ${admin?'':'AND u.id=?'} GROUP BY u.id ORDER BY u.active DESC,u.name,u.id`,month,...(admin?[]:[target]));
  const person=target?team.find(u=>u.id===target):team[0];
  const today=fieldToday();
  if(!person){
    if(target)fail('请选择有效印尼销售 / Pilih sales Indonesia',404);
    return {team,month,today};
  }
  const entries=await selectRows(db,month,person.id);
  const result=entries.find(r=>r.kind==='result'),closed=result?.review==='approved';
  const details=closed?JSON.parse(result.payload_json):await calculate(db,month,person.id,entries,admin);
  // Approved leave can arrive after a daily declaration, requiring resubmission.
  const activeRecords=[...details.days,...details.leads,...details.stores.flatMap(s=>s.periods)];
  person.rejected=activeRecords.filter(r=>r.review==='rejected').length;
  person.pending=activeRecords.filter(r=>r.review==='pending').length;
  return {team,month,today,salesUserId:person.id,admin,closed,closedAt:closed?result.updated_at:null,
    canReview:admin&&!closed,canEdit:!admin&&!closed,revision:revision(entries),resultVersion:result?.version||0,...details};
}

function businessDate(p,today) {
  const value=check(p.date,10,10);
  if(!/^20\d\d-\d\d-\d\d$/.test(value) || !value.startsWith(p.month+'-') || value>today ||
     !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10)!==value)
    fail('日期须在本月且不晚于今天 / Tanggal harus dalam bulan pilihan dan tidak melebihi hari ini');
  return value;
}
function dailyReport(p,today,now) {
  const attendance=check(p.attendance);
  if(!['present','sick','permission','absent','leave','off'].includes(attendance))fail('请选择出勤状态 / Pilih kehadiran');
  const report=attendance==='off'?'':check(p.report);
  if(attendance!=='off'&&!['complete','incomplete','missing'].includes(report))fail('请选择日报状态 / Pilih status laporan');
  const summary=check(p.summary,1000,report==='complete'?1:0),proof=check(p.proof,2000);
  if(proof&&!validProof(proof))fail('请使用 HTTPS 证明链接 / Gunakan tautan HTTPS');
  return {attendance,report,summary,proof,submittedOn:today,submittedAt:now};
}
function paymentReport(p,today) {
  const {period,amount}=p,proof=check(p.proof,2000);
  const last=new Date(Date.UTC(Number(p.month.slice(0,4)),Number(p.month.slice(5)),0)).getUTCDate();
  const end=p.month+'-'+(period===1?15:Math.min(last,30));
  if(today<p.month+(period===1?'-01':'-16') || (amount===0 && today<end))
    fail('本期未开始或尚不能确认未付款 / Periode belum dimulai atau belum dapat mencatat nol');
  if(!Number.isSafeInteger(amount)||amount<0||amount>1e12||(amount===0?!!proof:!validProof(proof)))
    fail('请输入有效金额，有回款需提供 HTTPS 凭证，未付款填 0 并留空凭证 / Periksa nominal dan bukti HTTPS. Nol tanpa bukti.');
  return {amount,proof,note:check(p.note,500)};
}

export async function mutateKpi(db,actor,p) {
  if(!p||typeof p!=='object'||Array.isArray(p))fail('请求无效 / Permintaan tidak valid');
  const {action,month}=p,id=scope(actor,month,p.salesUserId);
  const manager=['roster','weight','review','close','reopen'].includes(action);
  if(!id || manager!==(actor.role==='管理员') || id===actor.id&&manager)
    fail('该操作仅限相应岗位 / Peran tidak sesuai',403);
  const operation=check(p.operationId,100,1);
  await assertWritable(db);
  const user=await db.prepare("SELECT active FROM users WHERE id=? AND role='销售' AND site='印尼'").bind(id).first();
  if(!user||(!manager&&!user.active))fail('无效销售账号 / Akun tidak aktif',403);
  const replay=await db.prepare('SELECT actor_id,request_json FROM system_operations WHERE id=?').bind(operation).first();
  if(replay){
    if(replay.actor_id!==actor.id || replay.request_json!==JSON.stringify(p))changed();
    return {ok:true,replayed:true};
  }
  const now=new Date().toISOString(),today=new Date(Date.parse(now)+7*3600000).toISOString().slice(0,10);
  const entries=await selectRows(db,month,id);
  const kind=action==='review'?p.kind:['close','reopen'].includes(action)?'result':action;
  const result=entries.find(r=>r.kind==='result');
  if((result?.review==='approved')!==(action==='reopen'))fail('月份已锁定或状态有变，请刷新 / Status periode berubah',409);
  const period=kind==='payment'?p.period:0;
  if(kind==='payment'&&![1,2].includes(period))fail('请选择付款时段 / Pilih periode');
  const key=action==='review'?check(p.key,160,1):
    action==='daily'?businessDate(p,today):
    action==='payment'?check(p.customerId,160,1):
    action==='lead'&&!p.key?crypto.randomUUID():
    action==='contact'||action==='lead'?check(p.key,160,1):'month';
  const prev=entries.find(sameEntry(kind,key,period));
  if(p.version!==(prev?.version??0))changed();
  let review='pending',reason='',payload;
  let extra='1',extraArgs=[];
  const setup=[];
  if(action==='review'){
    if(!['daily','payment','lead'].includes(kind)||prev?.review!=='pending'||!['approved','rejected'].includes(p.decision))
      fail('请选择待审记录 / Pilih entri untuk verifikasi');
    if(prev.updated_by===actor.id)fail('不能自审 / Tidak dapat menyetujui sendiri',403);
    review=p.decision;
    reason=check(p.reason,500,review==='rejected'?2:0);
    payload=JSON.parse(prev.payload_json);
    if(kind==='daily'&&review==='approved'){
      const day=(await kpiSources(db,id,month)).days.find(d=>d.date===key);
      if(day?.leave&&day.leave!==payload.attendance)changed();
    }
  }else if(action==='daily'){
    payload=dailyReport(p,today,now);
    const day=(await kpiSources(db,id,month)).days.find(d=>d.date===key);
    if(day?.leave&&payload.attendance!==day.leave)fail('请按已批准假别提交 / Ikuti cuti yang disetujui');
  }else if(action==='contact'){
    const date=businessDate(p,today);
    if(key!==String(Math.ceil(Number(date.slice(-2))/7))||!['done','failed','planned','pending'].includes(p.status))
      fail('请核对联系日期及状态 / Periksa minggu dan status');
    payload={date,name:check(p.name,160,1),channel:check(p.channel,160,1),result:check(p.result,1000),status:p.status};
    review='recorded';
  }else if(action==='lead'){
    if(p.key&&!prev)changed();
    const contact=check(p.contact,160,1),normalized=normalizeContact(contact);
    if(!normalized)fail('请填写联系方式 / Isi kontak');
    if(entries.some(r=>r.kind==='lead'&&r.entry_key!==key&&normalizeContact(JSON.parse(r.payload_json).contact)===normalized))
      fail('当月已登记该联系方式，请修改已有记录 / Kontak sudah terdaftar bulan ini, perbarui entri lama',409);
    payload={date:businessDate(p,today),contact,name:check(p.name,160,1),need:check(p.need,1000,1),next:check(p.next,1000)};
  }else if(action==='payment'||action==='roster'){
    const {customers}=await kpiSources(db,id,month);
    const {accounts,rosterOptions,rosterVersion,reserved}=await rosterFor(db,month,id,entries,customers);
    let roster;
    if(action==='roster'){
      if(!Array.isArray(p.customerIds)||!p.customerIds.length)fail('请选择考核门店 / Pilih toko');
      const ids=new Set(p.customerIds);
      roster=rosterOptions.filter(c=>ids.has(c.id)).map(storeSnapshot);
      if(roster.length!==p.customerIds.length || rosterOptions.some(c=>c.locked&&!ids.has(c.id)))
        fail('名册有变动或含已填报门店，请核对 / Periksa daftar dan toko yang sudah dilaporkan',409);
      payload={stores:roster};
      reason=check(p.reason,500,2);
      review='recorded';
    }else{
      if(reserved.has(key))changed();
      if(!accounts.some(c=>c.id===key))fail('门店不在本人名册 / Toko di luar daftar Anda',403);
      payload=paymentReport(p,today);
      if(!rosterVersion){
        roster=accounts.map(storeSnapshot);
        setup.push(db.prepare(`INSERT INTO field_kpi_entries
          (id,month,sales_user_id,kind,entry_key,review,payload_json,version,updated_by,updated_at)
          VALUES(?,?,?,'roster','month','recorded',?,1,?,?)`)
          .bind(crypto.randomUUID(),month,id,JSON.stringify({stores:roster}),actor.id,now));
      }
    }
    if(roster){
      extra=`NOT EXISTS (SELECT 1 FROM field_kpi_entries e,json_each(e.payload_json,'$.stores') s
        WHERE e.month=? AND e.kind='roster' AND e.sales_user_id<>?
        AND json_extract(s.value,'$.id') IN (SELECT value FROM json_each(?)))`;
      extraArgs=[month,id,JSON.stringify(roster.map(c=>c.id))];
    }
  }else if(action==='weight'){
    if(!Number.isInteger(p.paymentWeight)||p.paymentWeight<0||p.paymentWeight>100)fail('付款权重须为 0 至 100 的整数 / Bobot harus bilangan bulat 0–100');
    payload={paymentWeight:p.paymentWeight}; review='recorded';
  }else if(action==='close'){
    if(month>=today.slice(0,7))fail('月末结束后才能归档 / Tunggu akhir bulan');
    if(p.revision!==revision(entries))changed();
    payload=await calculate(db,month,id,entries);
    if(payload.score.total===null)fail('仍有待填、待审或未核实项目，请先核对 / Lengkapi data dan verifikasi');
    if(JSON.stringify(p.score)!==JSON.stringify(payload.score))changed();
    review='approved';
  }else if(action==='reopen'){
    reason=check(p.reason,500,2);
    review='open';payload={};
  }else fail('不支持的操作 / Tindakan tidak valid');

  // A second tap or an unchanged form must not reset approval or turn an
  // on-time report into a late one. Rejected entries still allow resubmission.
  if(prev && ['daily','payment','lead'].includes(action) && ['pending','approved'].includes(prev.review)){
    const saved=JSON.parse(prev.payload_json);
    if(Object.keys(payload).every(k=>k==='submittedOn'||k==='submittedAt'||saved[k]===payload[k]))
      return {ok:true,unchanged:true,key,version:prev.version};
  }

  // Check the whole monthly revision atomically so that closing, correcting and
  // approving concurrent requests cannot overwrite each other or duplicate leads.
  const guard=`(SELECT COALESCE(SUM(version),0) FROM field_kpi_entries WHERE month=? AND sales_user_id=?)=? AND (${extra})`;
  const entryId=prev?.id||crypto.randomUUID(),version=p.version+1;
  const audit={month,salesUserId:id,kind,key,period,version,review,reason,
    ...(kind==='result'?{score:(action==='close'?payload:JSON.parse(result.payload_json)).score.total}:{}),
    ...(kind==='weight'?{paymentWeight:payload.paymentWeight}:{})};
  await atomicBatch(db,[
    guardStatement(db,actor,'field.kpi.'+action,guard,[month,id,revision(entries),...extraArgs],operation,p),
    ...setup,
    db.prepare(`INSERT INTO field_kpi_entries
      (id,month,sales_user_id,kind,entry_key,period,review,payload_json,reason,version,updated_by,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        review=excluded.review,payload_json=excluded.payload_json,reason=excluded.reason,
        version=excluded.version,updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
      .bind(entryId,month,id,kind,key,period,review,JSON.stringify(payload),reason,version,actor.id,now),
    db.prepare(`INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at)
      VALUES(?,?,'field_kpi',?,?,?,?,?)`).bind(crypto.randomUUID(),'field.kpi.'+action,entryId,JSON.stringify(audit),actor.id,actor.name,now)
  ]);
  return {ok:true,key,version};
}
