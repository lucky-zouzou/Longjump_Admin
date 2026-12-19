import assert from 'node:assert/strict';
import test from 'node:test';
import {answerEmployee} from '../lib/employee-assistant.mjs';
import {answerPublic} from '../lib/employee-public.mjs';
import {requireModelResponse,modelFailureReason} from '../lib/employee-model.mjs';
test('Common assignment and quote questions can be handled locally with role-specific guides',async()=>{
 const options={apiKey:'example',request:async()=>assert.fail('no remote call permitted')};
 for(const [role,question,id] of [['管理员','我该怎么把本月的指标派给各位同事？','targets'],['销售','我想把几个款式的图和单价整理到同一份文件里，在哪操作？','id-quote-export']]){
  const res=await answerEmployee({id:'local-'+role,site:'印尼',channel:'TikTok',role},{question},options);
  assert.equal(res.guide?.id,id);assert.equal(res.source,'handbook');
 }
});
test('Service errors are distinct from no sources, rate limiting is not exhausted credit and no upstream details are shown',async()=>{
 for(const [status,code,message] of [[401,'x',/验证失败/],[403,'x',/项目权限/],[429,'rate_limit_exceeded',/频繁/],
   [429,'insufficient_quota',/额度/],[404,'model_not_found',/尚未开通/],[504,'x',/超时/],[503,'x',/服务异常/],[400,'x',/接口参数/]]){
  const request=async()=>Response.json({error:{code,message:'secret-notice-test'}},{status});
  const answer=await answerPublic('公开查询管理软件发布公告',{apiKey:'test-123',request});
  assert.equal(answer.source,'public-unavailable');assert.match(answer.answer,message);
  assert.doesNotMatch(JSON.stringify(answer),/secret-notice-test|test-123/);
 }
 await assert.rejects(requireModelResponse(new Response('broken')),e=>/无法读取/.test(modelFailureReason(e)));
 assert.match(modelFailureReason(new DOMException('ignored','TimeoutError')),/超时/);
});
