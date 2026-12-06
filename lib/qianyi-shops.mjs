// IDs, not display names, are the accounting identity. Names are saved as evidence.
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
export async function qianyiShopDirectory(db,{activeOnly=false,day=today()}={}){
 const [result,directory]=await Promise.all([db.prepare('SELECT id,name,site,channel,currency,active,auth_status,seen_at FROM qianyi_shops ORDER BY site,channel,name,id').all(),db.prepare('SELECT revision,payload_json FROM business_directory_versions WHERE effective_date<=? ORDER BY effective_date DESC,revision DESC LIMIT 1').bind(day).first()]);
 const approved=directory?JSON.parse(directory.payload_json):null;
 return (result.results||[]).filter(s=>['印尼','马来西亚','泰国','越南','菲律宾'].includes(s.site)&&['TikTok','Shopee'].includes(s.channel)).map(s=>({...s,erpActive:s.active,active:Number(Boolean(s.active)&&(!approved||approved.some(a=>a.id===s.id&&a.operating))),directoryDate:day,directoryVersion:directory?.revision||0})).filter(s=>!activeOnly||s.active);
}
export function matchBudgetShop(shops,data,site){
 const candidates=shops.filter(s=>s.site===site&&s.channel===data.channel&&(data.shopId?s.id===data.shopId:s.name===data.shop));
 return candidates.length===1?candidates[0]:null;
}
export function requireQianyiShop(shops,id,{site,channel}={}){
 const shop=typeof id==='string'&&shops.find(s=>s.id===id&&s.active===1);
 if(!shop){const e=new Error('请选择千易中正在使用的店铺');e.status=400;throw e;}
 if(site&&site!==shop.site||channel&&channel!==shop.channel){const e=new Error('店铺与国家或平台不一致');e.status=403;throw e;}
 return shop;
}
export const shopSnapshot=s=>({shopId:s.id,shop:s.name,shopName:s.name,shopSource:'qianyi'});
export const shopGuard=s=>({sql:`EXISTS(SELECT 1 FROM qianyi_shops WHERE id=? AND site=? AND channel=? AND active=1)
 AND (NOT EXISTS(SELECT 1 FROM business_directory_versions WHERE effective_date<=?) OR EXISTS(SELECT 1 FROM json_each((SELECT payload_json FROM business_directory_versions WHERE effective_date<=? ORDER BY effective_date DESC,revision DESC LIMIT 1)) j WHERE json_extract(j.value,'$.id')=? AND json_extract(j.value,'$.operating')=1))`,args:[s.id,s.site,s.channel,s.directoryDate||today(),s.directoryDate||today(),s.id]});
