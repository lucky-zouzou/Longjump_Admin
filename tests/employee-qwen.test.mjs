import test from 'node:test';
import assert from 'node:assert/strict';
import {employeeConnection,employeeModelConfig,employeeOptionsFromEnv,modelSelection} from '../lib/employee-model.mjs';
import {readEmployeeModelConfig} from '../server/employee-model-config.mjs';
import {answerEmployee,answerWithKnowledge} from '../lib/employee-assistant.mjs';
import {chooseBusinessTool} from '../lib/employee-business-router.mjs';
import {answerPublic,qwenWebAnswer} from '../lib/employee-public.mjs';
import {fixture} from './fixtures.mjs';
const config={provider:'qwen',apiKey:'fixture-only'};
const completion=(value,finish='stop')=>Response.json({choices:[{finish_reason:finish,message:{role:'assistant',content:JSON.stringify(value)}}]});
const studio={id:'qwen-studio',role:'拍摄剪辑',email:'private@example.test'};
const web=(content='请参考官方说明[ref_1]。',url='https://seller.shopee.co.id/help')=>({output:{choices:[{finish_reason:'stop',message:{content}}],search_info:{search_results:[{index:1,url,title:'卖家帮助'}]}}});

test('千问配置只允许北京官方域名，客户端不能把密钥带去任意地址',()=>{
 assert.equal(employeeModelConfig(config).model,'qwen-plus');
 assert.match(employeeModelConfig({...config,baseURL:'https://llm-fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/'}).baseURL,/llm-fixture/);
 for(const baseURL of ['http://dashscope.aliyuncs.com/compatible-mode/v1','https://dashscope-intl.aliyuncs.com/compatible-mode/v1','https://dashscope.aliyuncs.com.evil.test/compatible-mode/v1','https://user@dashscope.aliyuncs.com/compatible-mode/v1','https://dashscope.aliyuncs.com/compatible-mode/v1?token=x','https://dashscope.aliyuncs.com:8443/compatible-mode/v1','https://127.0.0.1/compatible-mode/v1'])assert.throws(()=>employeeModelConfig({...config,baseURL}));
 assert.throws(()=>employeeModelConfig({provider:'unknown'}));
 assert.equal(employeeConnection({...config,baseURL:'https://invalid.test'}).configured,false);
 assert.ok(!JSON.stringify(employeeConnection(config)).includes(config.apiKey));
});

test('Node和Worker按提供方选密钥，缺千问密钥时不复用OpenAI',()=>{
 const values={EMPLOYEE_AI_PROVIDER:'qwen',OPENAI_API_KEY:'OPENAI-ONLY'};
 assert.equal(employeeOptionsFromEnv(values).apiKey,'');
 let path;const missing=readEmployeeModelConfig(values,p=>{path=p;throw Error('missing');});
 assert.equal(path,'secrets/qwen_api_key.txt');assert.equal(missing.apiKey,'');
 assert.equal(readEmployeeModelConfig({...values,DASHSCOPE_API_KEY:' QWEN-ONLY '},()=>assert.fail()).apiKey,'QWEN-ONLY');
 assert.equal(readEmployeeModelConfig({OPENAI_API_KEY:'OPENAI-ONLY'},()=>assert.fail()).apiKey,'OPENAI-ONLY');
 assert.equal(readEmployeeModelConfig({EMPLOYEE_AI_PROVIDER:'invalid',OPENAI_API_KEY:'secret'},()=>assert.fail()).apiKey,'');
 assert.equal(readEmployeeModelConfig({...values,LOONGJUMP_QWEN_KEY_FILE:'/private/example'},p=>{assert.equal(p,'/private/example');return ' FILE-KEY\n';}).apiKey,'FILE-KEY');
});

test('千问只看到已授权指引，JSON选择成功后逐字使用内部手册',async()=>{
 const r=await answerEmployee(studio,{question:'怎么交片？',page:'cost-profit',previous:'finance-day'},{...config,request:async(url,init)=>{
  assert.equal(url,'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(init.headers.authorization,'Bearer fixture-only');assert.equal(init.redirect,'error');
  const body=JSON.parse(init.body);assert.equal(body.model,'qwen-plus');assert.equal(body.enable_thinking,false);assert.equal(body.enable_search,false);assert.equal(body.response_format.json_schema.strict,true);
  assert.ok(!init.body.includes(studio.email)&&!init.body.includes('finance-day'));assert.equal(body.reasoning,undefined);
  return completion({intent:'step',id:'studio',step:2});
 }});
 assert.equal(r.source,'qwen');assert.equal(r.answer,r.guide.steps[1]);
});

test('千问截断、越权选择、非法JSON和拒答均回到本地手册，不调用另一家模型',async()=>{
 for(const [i,response] of [completion({intent:'steps',id:'finance-day',step:0}),completion({intent:'steps',id:'studio',step:0},'length'),completion({intent:'step',id:'studio',step:9}),Response.json({choices:[{finish_reason:'stop',message:{content:'invalid'}}]}),Response.json({choices:[{finish_reason:'stop',message:{refusal:'no',content:'{}'}}]})].entries()){
  let calls=0;
  const r=await answerEmployee({...studio,id:'invalid-qwen-'+i},{question:'怎么交片？'},{...config,request:async url=>{calls++;assert.match(url,/dashscope/);return response;}});
  assert.equal(r.source,'handbook');assert.equal(r.guide,null);assert.equal(calls,1);
 }
});

test('千问业务工具仅接受白名单且不向模型发送业务台账',async()=>{
 let body;const tool=await chooseBusinessTool('最近卖货咋样',{...config,request:async(_,init)=>{body=JSON.parse(init.body);return completion({tool:'sales'});}});
 assert.equal(tool,'sales');assert.equal(body.messages[1].content,'最近卖货咋样');assert.ok(!('tools' in body));
 assert.equal(await chooseBusinessTool('test',{...config,request:async()=>completion({tool:'delete'})}),null);
});

test('无密钥或外部错误不阻断经营事实；切换千问后业务权限仍生效',async t=>{
 const f=fixture();t.after(()=>f.sqlite.close());
 const options={...config,now:'2026-11-23T04:00:00Z',request:()=>assert.fail('ledger must stay internal')};
 const r=await answerWithKnowledge(f.db,f.users.admin,{question:'昨天销售怎么样'},options);assert.equal(r.source,'ledger');
 const denied=await answerWithKnowledge(f.db,f.users.indonesia,{question:'昨天菲律宾销售怎么样'},options);assert.match(denied.answer,/只能|本站|范围/);
 const about=await answerWithKnowledge(f.db,f.users.admin,{question:'你接入千问了吗？'},options);assert.match(about.answer,/千问.*qwen-plus/);assert.doesNotMatch(about.answer,/GPT/);
 const privateReply=await answerWithKnowledge(f.db,{...studio,id:'private-qwen'},{question:'客户电话是08123456789，怎么交片？'},options);assert.notEqual(privateReply.source,'qwen');
});

test('千问额度不足与用户取消有明确退路，不泄露上游错误内容',async()=>{
 const r=await answerEmployee({...studio,id:'quota-qwen'},{question:'怎么交片？'},{...config,request:async()=>Response.json({code:'Arrearage',message:'private token detail'},{status:400})});
 assert.match(r.notice,/额度不足/);assert.ok(!JSON.stringify(r).includes('private token'));
 const c=new AbortController();c.abort(Error('cancelled'));
 await assert.rejects(modelSelection({name:'test',schema:{},input:'test',instructions:'test'},{...config,signal:c.signal,request:async(_,init)=>{init.signal.throwIfAborted();}}),/cancelled/);
});

test('千问公开检索走带来源的原生接口，只接收官方出处并匹配角标',async()=>{
 const r=await answerPublic('公开查询 Shopee 最新官方政策',{...config,request:async(url,init)=>{
  assert.equal(url,'https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation/generation');
  const body=JSON.parse(init.body);assert.equal(body.parameters.search_options.forced_search,true);assert.equal(body.parameters.search_options.enable_source,true);assert.equal(body.parameters.search_options.enable_citation,true);assert.equal(body.parameters.enable_thinking,false);
  return Response.json(web());
 }});
 assert.equal(r.source,'public-web');assert.equal(r.answer,'请参考官方说明。');assert.equal(r.citations[0].url,'https://seller.shopee.co.id/help');assert.equal(r.citations[0].start,7);
 for(const bad of [web('未附出处'),web('说明[ref_2]'),web('说明[ref_无]'),web('说明[ref_1]','javascript:alert(1)'),web('说明[ref_1]','https://shopee.co.id.evil.test')])assert.equal(qwenWebAnswer(bad,['shopee.co.id']),null);
});

test('千问公开检索没有来源或额度时不编造答案，内部敏感问题不外发',async()=>{
 const question='公开查询 Shopee 最新官方政策';
 const missing=await answerPublic(question,{...config,request:async()=>Response.json(web('没有出处'))});assert.equal(missing.source,'public-unavailable');
 const quota=await answerPublic(question,{...config,request:async()=>Response.json({code:'Arrearage'},{status:400})});assert.match(quota.answer,/千问.*额度/);
 const secret=await answerPublic('客户电话08123456789，查公开资料',{...config,request:()=>assert.fail('private data must stay local')});assert.equal(secret.source,'public-unavailable');
});
