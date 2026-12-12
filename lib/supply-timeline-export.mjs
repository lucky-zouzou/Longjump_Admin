const labels={done:'已完成',active:'进行中',attention:'待重提',pending:'未开始',skipped:'已跳过',unknown:'记录待补全',historical:'历史结转'};
const stamp=v=>!v?'':/^\d{4}-\d{2}-\d{2}$/.test(v)?v+'（按日）':new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
const cell=v=>'"'+(/^[=+@\-]/.test(String(v))?'\t':'')+String(v).replaceAll('"','""')+'"';
export function supplyTimelineCsv(rows){
 const cells=[['备货月','单据','阶段记录键（同键去重）','系列/计划','当前环节','责任人','环节','状态','开始（北京时间）','完成（北京时间）','耗时小时','时间精度']];
 for(const r of rows)for(const s of r.stages)cells.push([r.month,r.id,s.key,r.title,r.current==='historical'?'线下历史结转':r.current==='done'?'已完成':r.stages.find(x=>x.id===r.current)?.label||'待核对',s.owner,s.label,labels[s.state]||s.state,stamp(s.start),stamp(s.end),s.duration?String(s.duration.hours):'',s.duration?.precision==='day'?'按日':s.duration?'按小时':'待补全']);
 return '\uFEFF'+cells.map(r=>r.map(cell).join(',')).join('\r\n');
}
