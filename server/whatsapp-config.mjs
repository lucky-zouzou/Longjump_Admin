import {readFileSync,realpathSync,statSync} from 'node:fs';
import {isAbsolute,resolve,sep} from 'node:path';

export function readWhatsAppConfig(file=process.env.LOONGJUMP_WHATSAPP_FILE){
 if(!file)return {};
 try{
  if(!isAbsolute(file))throw Error();
  const path=realpathSync(file),stat=statSync(path);
  if(!stat.isFile()||stat.size>32768||['public','dist','dist-node'].some(dir=>path.startsWith(resolve(dir)+sep)))throw Error();
  const c=JSON.parse(readFileSync(path,'utf8'));
  if(c.enabled!==true)return {};
  const valid=(v,pattern)=>typeof v==='string'&&pattern.test(v);
  if(!valid(c.phoneNumberId,/^\d{1,32}$/)||!valid(c.wabaId,/^\d{1,32}$/)||
     !valid(c.appSecret,/^[!-~]{16,256}$/)||!valid(c.verifyToken,/^[!-~]{16,256}$/)||c.appSecret===c.verifyToken)throw Error();
  if(c.allowSend===true&&(!valid(c.accessToken,/^[!-~]{16,4096}$/)||!valid(c.apiVersion,/^v[1-9]\d*\.\d+$/)))throw Error();
  if(c.template&&(!valid(c.template.name,/^[a-z0-9_]{1,256}$/)||!valid(c.template.body,/^[^{}]{1,1024}$/)||
    c.template.approved!==true||c.template.language!=='id'))throw Error();
  return c;
 }catch{throw Object.assign(Error('WhatsApp 配置无效，请联系管理员核对服务端配置'),{status:503})}
}
