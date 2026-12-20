import {CostError,cents,date,fail,number,text} from './cost-profit-model.mjs';
import {SITE_CURRENCIES} from './sales-data.mjs';
import {assertFinanceOpen} from './finance-periods.mjs';
import {mutateStoreCosts,readStoreCosts} from './store-cost-statements.mjs';

export function adsReference(accountId,day){
 if(typeof accountId!=='string'||!/^[\w-]{1,100}$/.test(accountId))fail('须填写 Shopee 广告店铺 ID');
 return 'SPAD:'+accountId+':'+day;
}

export function adDay(day,currency){
 if(!Object.values(SITE_CURRENCIES).includes(currency))fail('须按 Shopee 店铺原币报送消耗');
 const offset=['MYR','PHP'].includes(currency)?8:7;
 const today=new Date(Date.now()+offset*3600000).toISOString().slice(0,10);
 if(date(day)!==day||day>=today)fail('广告消耗只接受店铺当地已结束的完整日');
}

export function adAmount(value){
 if(!['string','number'].includes(typeof value)||!/^\d+(?:\.\d{1,2}0*)?$/.test(String(value)))fail('广告消耗须明确到分，缺失不可补零');
 return number(value,'广告实际消耗').toFixed(2);
}

const review=message=>({status:'review',message,candidates:[]});

async function inspect(db,actor,feed){
 const {accountId,shopId,date:day,currency,amount}=feed;
 if(feed.kind!=='ads')return review('仅可匹配 Shopee 广告实际消耗');
 adDay(day,currency);
 const reference=adsReference(accountId,day),expense=adAmount(amount),minor=cents(Number(expense));
 const {shops,rows}=await readStoreCosts(db,actor,{from:day,to:day});
 const shop=shops.find(s=>s.id===shopId);
 if(!shop?.active||shop.channel!=='Shopee')return review('请检查千易店铺 ID 和该日生效的 Shopee 运营名单');
 if(shop.currency!==currency||SITE_CURRENCIES[shop.site]!==currency)return review('原币与千易店铺及所在国家不一致，请检查广告账号映射');
 const conflicts=rows.filter(s=>s.category==='ads'&&s.status!=='void'&&
  (s.shop_id===shopId||s.source_reference===reference));
 if(conflicts.length){
  const [row]=conflicts;
  if(conflicts.length===1&&row.shop_id===shopId&&row.from_date===day&&row.to_date===day&&
     row.source_reference===reference&&row.amount_minor===minor&&row.currency===currency){
   return {status:'duplicate',message:'已存在相同账号、店铺、日期与原币金额的广告费用，可关联原单',
    candidates:[],canLink:true,existingId:row.statement_key};
  }
  return review('已有重叠费用期间或同一广告来源记录，请核对原单并按需修订');
 }
 await assertFinanceOpen(db,day);
 const detail=day+' · '+currency+' '+expense+' · Shopee 账号 '+accountId;
 return {status:'matched',shop,message:'确认该店当日全部广告消耗均已纳入；另有投放时请登记完整账单',
  candidates:[{id:shop.id,label:shop.name+' · '+shop.site+' Shopee',detail}]};
}

export async function adsMatch(db,actor,feed){
 try{
  const result=await inspect(db,actor,feed);
  delete result.shop;
  return result;
 }catch(error){
  if(error instanceof CostError&&[400,409].includes(error.status))return review(error.message);
  throw error;
 }
}

export async function applyAdsMatch(db,actor,feed,{targetId,reason,operationId}){
 const result=await inspect(db,actor,feed);
 if(result.status!=='matched')fail(result.message,409);
 if(targetId!==result.shop.id)fail('只能提交已匹配的原店铺广告费用',409);
 const reference=adsReference(feed.accountId,feed.date);
 const evidence=[
  'Shopee 广告实际消耗',feed.externalId!==reference&&feed.externalId,
  feed.reference!==reference&&feed.reference,feed.evidence,text(reason,'核对依据',500)
 ].filter(Boolean).join(' · ');
 // The operator confirms coverage here; only a different reviewer may post it.
 return mutateStoreCosts(db,actor,{
  action:'costStatementSave',revision:0,confirmed:true,category:'ads',shopId:targetId,
  from:feed.date,to:feed.date,amount:feed.amount,currency:feed.currency,reference,evidence
 },{shop:result.shop,operationId:text(operationId,'操作编号',120)});
}
