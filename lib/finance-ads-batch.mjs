import {decideFeed,requireFeedAccess} from './finance-feeds.mjs';
import {FeedError} from './finance-feed-format.mjs';

// Each decision has its own transaction. A changed shop, amount or revision
// cannot invalidate earlier successes or bypass the independent cost review.
export async function applyBatchAds(db,actor,{records,reason,confirmed}={}){
 await requireFeedAccess(db,actor);
 if(!Array.isArray(records)||!records.length||records.length>15)throw new FeedError('每次请选择 1 至 15 条广告消耗');
 if(confirmed!==true)throw new FeedError('请确认已逐条核对整店完整广告消耗');
 if(typeof reason!=='string'||reason.trim().length<4||reason.trim().length>300)throw new FeedError('请填写 4 至 300 字的核对依据');
 if(records.some(r=>typeof r?.id!=='string'||!r.id||r.id.length>100||typeof r.targetId!=='string'||!r.targetId||r.targetId.length>100||
  !Number.isSafeInteger(r.revision)||r.revision<0))throw new FeedError('请检查广告记录、版本和目标店铺');
 const ids=records.map(r=>r.id);
 if(new Set(ids).size!==ids.length)throw new FeedError('同一广告记录只能选择一次');
 const found=await db.prepare("SELECT id FROM finance_feed_entries WHERE kind='ads' AND id IN (SELECT value FROM json_each(?))")
  .bind(JSON.stringify(ids)).all();
 if(!found.success||!Array.isArray(found.results))throw new FeedError('广告记录读取失败，请刷新重试',503);
 const ads=new Set(found.results.map(r=>r.id));
 const result={applied:0,failed:[]};
 for(const {id,targetId,revision} of records){
  try{
   if(!ads.has(id))throw new FeedError('请选择有效的广告消耗记录');
   await decideFeed(db,actor,{id,targetId,revision,reason,confirmed,action:'applied'});
   result.applied++;
  }catch(error){
   const message=[400,403,409].includes(error?.status)?error.message:'登记结果待核对，请刷新后查看该条记录';
   result.failed.push({id,message});
  }
 }
 return result;
}
