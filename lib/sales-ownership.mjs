// Directory versions are ordered by effective date, then revision, newest first.
// Keep the original owner on an accepted source line, even on a handover day.
export function ownershipCalendar(versions){
 const calendar=versions.map(v=>({date:v.effective_date,shops:new Map(JSON.parse(v.payload_json).map(s=>[s.id,s]))}));
 return date=>calendar.find(v=>v.date<=date);
}

export function approvedOwner(shop,entry){
 return entry?.operating&&entry.site===shop.site&&entry.channel===shop.channel?entry.ownerId||null:null;
}

export function shopOwnership(shop,calendar,versions,records){
 const rosterAt=date=>calendar(date)?.shops.get(shop.id);
 const firstDate=versions.at(-1)?.effective_date||shop.assigned_at?.slice(0,10);
 const initial=versions.length?approvedOwner(shop,rosterAt(firstDate)):shop.user_id;
 const firstMonth=firstDate?.slice(0,7);
 // Preserve the initial setup exception only within its month and only where
 // an accepted line for that shop does not supply contrary evidence.
 const disputed=initial&&records.some(r=>r.originalOwner&&r.originalOwner!==initial&&r.date.slice(0,7)===firstMonth);
 const datedOwner=date=>{
  if(calendar(date))return approvedOwner(shop,rosterAt(date));
  if(!firstDate||date.slice(0,7)<firstMonth||disputed&&date<firstDate)return null;
  return initial||null;
 };
 return {datedOwner,rosterAt};
}
