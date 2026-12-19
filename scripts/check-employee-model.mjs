// Opt-in live check: sends fixed public/non-business prompts only. Never log a key.
import {readEmployeeModelConfig} from '../server/employee-model-config.mjs';
import {employeeConnection,employeeModelConfig,modelSelection} from '../lib/employee-model.mjs';
import {answerPublic} from '../lib/employee-public.mjs';

async function main(){
  if(process.argv.slice(2).some(x=>x!=='--search'))throw Error('invalid_arguments');
  const options=readEmployeeModelConfig();
  employeeModelConfig(options);
  const connection=employeeConnection(options);
  console.log(JSON.stringify(connection));
  if(!connection.configured){console.log('待配置：请在本机私密文件中填入对应地域的 API Key。未发送请求。');process.exitCode=2;return;}
  const started=performance.now();
  const raw=await modelSelection({
    name:'connection_check',instructions:'选择问题类型，只按 JSON Schema 返回。系统操作问题归 handbook，公开常识归 public。',
    input:'怎样查看系统的操作步骤？',maxTokens:100,
    schema:{type:'object',properties:{kind:{type:'string',enum:['handbook','public']}},required:['kind'],additionalProperties:false}
  },{...options,signal:AbortSignal.timeout(15000)});
  if(JSON.parse(raw).kind!=='handbook')throw Error('unexpected_selection');
  console.log(JSON.stringify({check:'structured-selection',ok:true,ms:Math.round(performance.now()-started)}));
  if(process.argv.includes('--search')){
    const started=performance.now();
    const answer=await answerPublic('公开查询阿里云百炼千问 API 的官方接入说明',options);
    if(answer.source!=='public-web'||!answer.citations?.length)throw Error('public_search_unverified');
    console.log(JSON.stringify({check:'public-search-with-sources',ok:true,citationCount:answer.citations.length,ms:Math.round(performance.now()-started)}));
  }
}
main().catch(error=>{
  // Allow only our known error codes; upstream bodies and environment never appear here.
  const safe=['invalid_arguments','invalid_model_provider','invalid_model','invalid_qwen_model','invalid_qwen_endpoint','model_not_configured','project_quota','model_access','model_unavailable','model_auth','model_forbidden','model_rate_limit','model_timeout','model_service','model_request','model_response','incomplete','unexpected_selection','public_search_unverified'];
  console.error('未通过：'+(safe.includes(error.message)?error.message:'request_or_response_failed'));
  process.exitCode=1;
});
