// Model configuration is server-owned. A request can never choose a provider or endpoint.
export const defaultEmployeeModel = 'gpt-6.2-sol';
export const defaultQwenBaseURL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';

export function employeeModelConfig(options={}) {
  const provider=options.provider||'openai';
  if(!['openai','qwen'].includes(provider))throw Error('invalid_model_provider');
  const model=options.model||(provider==='qwen'?'qwen-plus':defaultEmployeeModel);
  if(typeof model!=='string'||!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(model))throw Error('invalid_model');
  if(provider==='openai')return {provider,model,label:'OpenAI',baseURL:'https://api.openai.com/v1',region:''};
  if(!model.startsWith('qwen'))throw Error('invalid_qwen_model');
  const url=new URL(options.baseURL||defaultQwenBaseURL);
  const allowed=url.hostname==='dashscope.aliyuncs.com'||/^[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com$/.test(url.hostname);
  if(!allowed||url.protocol!=='https:'||url.port||url.username||url.password||url.search||url.hash||
    !/^\/compatible-mode\/v1\/?$/.test(url.pathname))throw Error('invalid_qwen_endpoint');
  return {provider,model,label:'阿里云百炼 · 千问',baseURL:url.origin+'/compatible-mode/v1',region:'中国内地（北京）'};
}

export function employeeConnection(options={}) {
  try {
    const {provider,model,label,region}=employeeModelConfig(options);
    return {provider,model,label,region,configured:!!options.apiKey};
  }catch{return {provider:'unavailable',model:'',label:'模型服务',region:'',configured:false};}
}

// Worker env and Node's private-file reader share the same provider/key selection.
export function employeeOptionsFromEnv(env) {
  const provider=env.EMPLOYEE_AI_PROVIDER||'openai';
  return {provider,model:env.EMPLOYEE_AI_MODEL,baseURL:env.EMPLOYEE_QWEN_BASE_URL,
    apiKey:provider==='qwen'?env.DASHSCOPE_API_KEY||'':provider==='openai'?env.OPENAI_API_KEY||'':''};
}

export async function requireModelResponse(response) {
  if(response.ok){
    try{return await response.json();}catch{throw Error('model_response');}
  }
  const error=await response.json().catch(()=>null);
  const code=error?.error?.code||error?.code;
  if(['credit_balance_exhausted','insufficient_quota','Arrearage','AllocationQuota.FreeTierOnly','QuotaExhausted'].includes(code))throw Error('project_quota');
  if(code==='model_not_found')throw Error('model_access');
  if(response.status===401)throw Error('model_auth');
  if(response.status===403)throw Error('model_forbidden');
  if(response.status===429)throw Error('model_rate_limit');
  if([408,504].includes(response.status))throw Error('model_timeout');
  if(response.status>=500)throw Error('model_service');
  if(response.status===400)throw Error('model_request');
  throw Error('model_unavailable');
}

// Only display fixed descriptions. Never echo provider messages or internal request details.
export function modelFailureReason(error){
  if(error?.name==='TimeoutError')return '模型响应超时，请稍后重试';
  const messages=new Map([
    ['model_auth','模型服务验证失败，请管理员检查连接配置'],
    ['model_forbidden','模型服务拒绝本次访问，请管理员核对项目权限'],
    ['model_rate_limit','模型请求过于频繁，请稍后重试'],
    ['model_timeout','模型响应超时，请稍后重试'],
    ['model_service','模型服务异常，请稍后重试'],
    ['model_request','模型未接受请求，请管理员核对接口参数'],
    ['model_response','模型返回的数据无法读取，请稍后重试'],
    ['model_access','当前项目尚未开通此模型'],
    ['project_quota','模型额度不足']
  ]);
  return messages.get(error?.message)||'';
}

// One provider per deployment. Don't keep keys or user input in the cooldown.
// A spent balance is distinct from a transient per-request rate limit.
const pausedUntil=new Map();
export async function requestOpenAI(body,{model,apiKey,signal,request=fetch}){
  if(!apiKey)throw Error('model_not_configured');
  const current=employeeModelConfig({model}).model;
  const reasoning=/^gpt-6(?:\.|-)/.test(current);
  if(request===fetch&&pausedUntil.get(current)>Date.now())throw Error('project_quota');
  const response=await request('https://api.openai.com/v1/responses',{
    method:'POST',redirect:'error',signal,
    headers:{authorization:'Bearer '+apiKey,'content-type':'application/json'},
    body:JSON.stringify({...body,model:current,store:false,
      reasoning:{effort:reasoning||body.tools?'low':'none'},
      max_output_tokens:reasoning?Math.max(body.max_output_tokens,body.tools?2400:1024):body.max_output_tokens})
  });
  try{return await requireModelResponse(response);}
  catch(error){
    if(request===fetch&&error.message==='project_quota')pausedUntil.set(current,Date.now()+60000);
    throw error;
  }
}

export async function modelSelection({instructions,input,schema,name,maxTokens=160},options={}) {
  const config=employeeModelConfig(options),request=options.request||fetch;
  if(!options.apiKey)throw Error('model_not_configured');
  if(config.provider==='qwen'){
    const body={
      model:config.model,messages:[{role:'system',content:instructions},{role:'user',content:input}],
      max_tokens:maxTokens,enable_thinking:false,enable_search:false,
      response_format:{type:'json_schema',json_schema:{name,strict:true,schema}}
    };
    const response=await request(config.baseURL+'/chat/completions',{
      method:'POST',redirect:'error',signal:options.signal,
      headers:{authorization:'Bearer '+options.apiKey,'content-type':'application/json'},body:JSON.stringify(body)
    });
    const payload=await requireModelResponse(response);
    const choice=payload?.choices?.[0];
    if(choice?.finish_reason!=='stop'||choice.message?.refusal||typeof choice.message?.content!=='string')throw Error('incomplete');
    return choice.message.content;
  }
  const payload=await requestOpenAI({max_output_tokens:maxTokens,instructions,input,
    text:{format:{type:'json_schema',name,strict:true,schema}}},options);
  if(payload?.status&&payload.status!=='completed')throw Error('incomplete');
  const text=payload?.output?.filter(x=>x.type==='message').flatMap(x=>x.content||[]).filter(x=>x.type==='output_text').map(x=>x.text).join('')||payload?.output_text;
  if(typeof text!=='string')throw Error('incomplete');
  return text;
}
