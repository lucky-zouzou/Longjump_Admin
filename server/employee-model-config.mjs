import {readFileSync} from 'node:fs';
import {employeeOptionsFromEnv} from '../lib/employee-model.mjs';

export function readEmployeeModelConfig(values=process.env,read=readFileSync) {
  const config=employeeOptionsFromEnv(values);
  if(config.apiKey)return {...config,apiKey:String(config.apiKey).trim()};
  const path=config.provider==='qwen'?(values.LOONGJUMP_QWEN_KEY_FILE||'secrets/qwen_api_key.txt'):
    config.provider==='openai'?(values.LOONGJUMP_OPENAI_KEY_FILE||'secrets/openai_api_key.txt'):null;
  if(path)try{config.apiKey=read(path,'utf8').trim();}catch{config.apiKey='';}
  return config;
}
