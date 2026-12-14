// Shared by the Node connector, D1 dispatch workflows and the warehouse picker.
// A label is never interpreted as a warehouse ID or matched by a substring.
export const warehouseKey=value=>String(value??'').trim().replace(/\s+/gu,' ').replace(/[a-z]/g,c=>c.toUpperCase());
const directorySql=`SELECT s.stock_source,s.warehouse_rules_json,w.payload_json
 FROM qianyi_settings s LEFT JOIN qianyi_snapshots w ON w.kind='warehouses' AND w.scope='all' WHERE s.id=1`;
const aliasSql='SELECT alias,warehouse_id AS warehouseId,warehouse_name AS warehouse FROM qianyi_warehouse_aliases ORDER BY alias_key';
function makeDirectory(row,mappings){
 const enabled=row?.stock_source==='qianyi';
 if(!enabled)return {enabled,warehouses:[],aliases:[]};
 const rules=JSON.parse(row.warehouse_rules_json||'[]'),snapshot=JSON.parse(row.payload_json||'[]');
 const warehouses=snapshot.filter(w=>w.status==='UNLOCK'&&w.country==='ID'&&String(w.id??'')&&warehouseKey(w.name)
  &&snapshot.filter(x=>String(x.id)===String(w.id)).length===1
  &&snapshot.filter(x=>x.country==='ID'&&warehouseKey(w.name)===warehouseKey(x.name)).length===1
  &&rules.filter(r=>String(r.id)===String(w.id)&&r.name===w.name&&r.site==='印尼').length===1
 ).map(w=>({id:String(w.id),name:w.name})).sort((a,b)=>a.id.localeCompare(b.id));
 const aliases=mappings.map(m=>({...m,stale:!warehouses.some(w=>w.id===m.warehouseId&&w.name===m.warehouse)
    ||warehouses.some(w=>warehouseKey(w.name)===warehouseKey(m.alias))}));
 return {enabled,warehouses,aliases};
}
export function outboundDirectory(sqlite){
 return makeDirectory(sqlite.prepare(directorySql).get(),sqlite.prepare(aliasSql).all());
}
export async function outboundDirectoryD1(db){
 const row=await db.prepare(directorySql).first();
 return makeDirectory(row,row?.stock_source==='qianyi'?(await db.prepare(aliasSql).all()).results:[]);
}
export function resolveOutboundWarehouse(directory,rawName){
 const key=warehouseKey(rawName);
 if(!directory?.enabled||!key)return null;
 const exact=directory.warehouses.filter(w=>warehouseKey(w.name)===key);
 const aliases=directory.aliases.filter(m=>warehouseKey(m.alias)===key);
 if(exact.length)return exact.length===1?exact[0]:null;
 if(aliases.length!==1||aliases[0].stale)return null;
 return directory.warehouses.find(w=>w.id===aliases[0].warehouseId&&w.name===aliases[0].warehouse)||null;
}
