import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import {openDatabase} from '../server/storage.mjs';
import {setAccount} from '../server/accounts.mjs';

test('千问HTTP：读取服务端配置，忽略客户端模型和密钥，缺密钥仍可查台账',async()=>{
  assert.ok(existsSync('dist-node/server/index.js'),'Run pnpm build:server first');
  const root=mkdtempSync(join(tmpdir(),'lj-qwen-http-'));
  const password='test-only-'+crypto.randomUUID(),{sqlite}=openDatabase(join(root,'business.sqlite'));
  setAccount(sqlite,{id:'admin',email:'admin@example.test',name:'测试管理员',role:'管理员',password});sqlite.close();
  const free=net.createServer();free.listen(0,'127.0.0.1');await once(free,'listening');
  const port=free.address().port;await new Promise(resolve=>free.close(resolve));
  const origin=`http://127.0.0.1:${port}`;
  const child=spawn(process.execPath,['server/index.mjs'],{env:{...process.env,NODE_ENV:'production',
    LOONGJUMP_DATA_DIR:root,LOONGJUMP_ORIGIN:origin,LOONGJUMP_ALLOW_HTTP:'1',PORT:String(port),HOST:'127.0.0.1',
    EMPLOYEE_AI_PROVIDER:'qwen',EMPLOYEE_AI_MODEL:'qwen-plus',EMPLOYEE_QWEN_BASE_URL:'https://dashscope.aliyuncs.com/compatible-mode/v1',
    DASHSCOPE_API_KEY:'',OPENAI_API_KEY:'fixture-openai-must-not-be-used',LOONGJUMP_QWEN_KEY_FILE:join(root,'missing-key'),
    LOONGJUMP_BACKUP_DIR:'',BEST_PARTNER_ID:'',BEST_API_SECRET:''},stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
  try{
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Server startup timeout: '+logs)),15000);
      child.stdout.on('data',b=>{if(String(b).includes('ready at')){clearTimeout(timer);resolve();}});
      child.once('exit',code=>{clearTimeout(timer);reject(Error('Server exited: '+code));});
    });
    assert.equal((await fetch(origin+'/api/employee-assistant')).status,401);
    const page=await fetch(origin+'/signin-with-chatgpt'),html=await page.text();
    const csrf=html.match(/name="csrf" value="([a-f0-9]+)"/)[1],pre=page.headers.getSetCookie()[0].split(';')[0];
    const login=await fetch(origin+'/signin-with-chatgpt',{method:'POST',redirect:'manual',
      headers:{origin,cookie:pre,'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({csrf,email:'admin@example.test',password})});
    assert.equal(login.status,303);
    const cookie=login.headers.getSetCookie().find(c=>c.startsWith('lj_session=')).split(';')[0];
    const home=await fetch(origin+'/api/employee-assistant',{headers:{cookie}});
    assert.equal(home.status,200);assert.match(home.headers.get('cache-control'),/no-store/);
    const body=await home.json();
    assert.deepEqual(body.connection,{provider:'qwen',model:'qwen-plus',label:'阿里云百炼 · 千问',region:'中国内地（北京）',configured:false});
    assert.ok(!JSON.stringify(body).includes('fixture-openai'));
    const post=async input=>{
      const r=await fetch(origin+'/api/employee-assistant',{method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(input)});
      assert.equal(r.status,200);return r.json();
    };
    const about=await post({question:'你接入千问了吗？',provider:'openai',model:'untrusted',apiKey:'fixture-injected',baseURL:'https://invalid.test'});
    assert.match(about.answer,/先用本地岗位手册/);assert.match(about.answer,/千问/);assert.doesNotMatch(about.answer,/GPT|untrusted|fixture/);
    const daily=await post({question:'昨天销售怎么样？',mode:'internal'});
    assert.equal(daily.source,'ledger');assert.match(daily.answer,/没有收到销售数据/);
    const step=await post({question:'上一步',previous:'finance-closure',previousStep:5,mode:'internal'});
    assert.equal(step.step,4);
    for(const invalid of [{wholesaleSku:'BAG-A\nBAG-B'},{previousStep:-1},{previousStep:999}]){
      const r=await fetch(origin+'/api/employee-assistant',{method:'POST',headers:{origin,cookie,'content-type':'application/json'},
        body:JSON.stringify({question:'有效期呢',...invalid})});
      assert.equal(r.status,400);
    }
  }finally{
    if(child.exitCode===null){const stopped=once(child,'exit');child.kill();await stopped;}
    rmSync(root,{recursive:true,force:true});
  }
});
