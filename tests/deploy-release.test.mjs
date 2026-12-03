import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const release='a'.repeat(40),script=fileURLToPath(new URL('../scripts/activate-release.sh',import.meta.url));
function activate(overrides={},withSync=false,withOverride=false,withBest=false,withEmployee=false,withFx=false,withFeishu=false,withQianyi=false){
 const dir=mkdtempSync(join(tmpdir(),'lj-deploy-'));
 try{
  writeFileSync(join(dir,'docker'),`#!/bin/bash
printf '%s\\n' "$*" >> "$MOCK_LOG"
if [ "$1" = compose ]; then shift; while [ "$1" = -f ]; do shift 2; done; set -- compose "$@"; fi
case "$1 $2" in
 'image inspect') printf 'LOONGJUMP_RELEASE=%s\\n' "$MOCK_RELEASE" ;;
 'compose config') printf '%s\\n' "$MOCK_IMAGE" ;;
 'compose ps') printf '%s\\n' "$MOCK_CONTAINER" ;;
 'inspect --format') printf 'sha256:previous-image\\n' ;;
 'tag '*|'compose up') exit 0 ;;
 *) echo 'Unexpected docker operation' >&2; exit 9 ;;
esac
`,{mode:0o755});
  if(withEmployee){
    mkdirSync(join(dir,'secrets/employee-assistant'),{recursive:true});
    writeFileSync(join(dir,'secrets/employee-assistant/api_key'),'synthetic');
  }
  if(withQianyi){mkdirSync(join(dir,'secrets/qianyi'),{recursive:true});writeFileSync(join(dir,'secrets/qianyi/credentials.json'),'{}');}
  if(withFeishu){
    mkdirSync(join(dir,'secrets/feishu'),{recursive:true});
    writeFileSync(join(dir,'secrets/feishu/credentials.json'),'{}');
  }
  if(withFx){
    mkdirSync(join(dir,'secrets/exchangerate'),{recursive:true});
    writeFileSync(join(dir,'secrets/exchangerate/api_key'),'synthetic');
  }
  if(withBest){
    mkdirSync(join(dir,'secrets/best-tracking'),{recursive:true});
    writeFileSync(join(dir,'secrets/best-tracking/credentials.json'),'{}');
  }
  if(withSync)writeFileSync(join(dir,'compose.inquiry-sync.yaml'),'services: {}\n');
  if(withOverride)writeFileSync(join(dir,'compose.override.yaml'),'services: {}\n');
  const result=spawnSync('/bin/bash',[script,release,'2'],{cwd:dir,encoding:'utf8',env:{...process.env,PATH:dir+':'+process.env.PATH,MOCK_LOG:join(dir,'calls'),MOCK_RELEASE:release,MOCK_IMAGE:'existing-project-app',MOCK_CONTAINER:'running-app',...overrides}});
  return {...result,calls:readFileSync(join(dir,'calls'),'utf8').trim().split('\n')};
 }finally{rmSync(dir,{recursive:true,force:true})}
}
test('发布保留旧镜像并仅切换已验证版本，使用现有 Compose 配置且禁止现场构建/拉取',()=>{
 const r=activate();assert.equal(r.status,0,r.stderr);
 assert.deepEqual(r.calls.slice(-3),[`tag sha256:previous-image loongjump-rollback:${release}-2`,`tag loongjump-release:${release} existing-project-app`,'compose up -d --no-build --pull never app']);
});
test('配置询盘桥接时使用持久私有环境覆盖文件，保留原 Compose 服务与回退镜像',()=>{
 const r=activate({},true);assert.equal(r.status,0,r.stderr);
 assert.ok(r.calls.includes('compose -f compose.yaml -f compose.inquiry-sync.yaml config --images app'));
 assert.equal(r.calls.at(-1),'compose -f compose.yaml -f compose.inquiry-sync.yaml up -d --no-build --pull never app');
 assert.ok(r.calls.includes(`tag sha256:previous-image loongjump-rollback:${release}-2`));
});
test('询盘环境扩展保留原服务器默认覆盖与显式 Compose 文件组合',()=>{
 const a=activate({},true,true);assert.equal(a.status,0,a.stderr);assert.equal(a.calls.at(-1),'compose -f compose.yaml -f compose.override.yaml -f compose.inquiry-sync.yaml up -d --no-build --pull never app');
 const b=activate({COMPOSE_FILE:'compose.yaml:custom.yaml'},true);assert.equal(b.status,0,b.stderr);assert.equal(b.calls.at(-1),'compose -f compose.yaml -f custom.yaml -f compose.inquiry-sync.yaml up -d --no-build --pull never app');
});
test('版本不匹配、应用镜像配置不明确或原容器缺失时不覆盖镜像、不重启',()=>{
 for(const invalid of [{MOCK_RELEASE:'old'},{MOCK_IMAGE:''},{MOCK_IMAGE:'one\ntwo'},{MOCK_IMAGE:'repo@sha256:fixed'},{MOCK_CONTAINER:''},{MOCK_CONTAINER:'one\ntwo'}]){
  const r=activate(invalid);assert.notEqual(r.status,0,JSON.stringify(invalid));assert.ok(!r.calls.some(s=>s.startsWith('tag ')||s.startsWith('compose up')),r.calls.join('\n'));
 }
});

test('百世凭据通过独立文件挂载，可与既有询盘和业务服务配置同时使用',()=>{
 const r=activate({},true,true,true);assert.equal(r.status,0,r.stderr);
 assert.equal(r.calls.at(-1),'compose -f compose.yaml -f compose.override.yaml -f compose.inquiry-sync.yaml -f compose.best-tracking.yaml up -d --no-build --pull never app');
});

test('助手通过独立只读文件挂载，与已有业务密钥同时启用',()=>{
 const r=activate({},true,true,true,true);
 assert.equal(r.status,0,r.stderr);
 assert.equal(r.calls.at(-1),'compose -f compose.yaml -f compose.override.yaml -f compose.inquiry-sync.yaml -f compose.employee-assistant.yaml -f compose.best-tracking.yaml up -d --no-build --pull never app');
});

test('专用汇率密钥单独挂载，保留其他服务配置并支持单独启用',()=>{
 const combined=activate({},true,true,true,true,true);
 assert.equal(combined.status,0,combined.stderr);
 assert.equal(combined.calls.at(-1),'compose -f compose.yaml -f compose.override.yaml -f compose.inquiry-sync.yaml -f compose.employee-assistant.yaml -f compose.best-tracking.yaml -f compose.exchangerate.yaml up -d --no-build --pull never app');
 const only=activate({},false,false,false,false,true);
 assert.equal(only.status,0,only.stderr);
 assert.equal(only.calls.at(-1),'compose -f compose.yaml -f compose.exchangerate.yaml up -d --no-build --pull never app');
});

test('飞书凭据挂载随发布保留，兼容独立启用和现有全部私密服务配置',()=>{
 const only=activate({},false,false,false,false,false,true);
 assert.equal(only.status,0,only.stderr);
 assert.equal(only.calls.at(-1),'compose -f compose.yaml -f compose.feishu.yaml up -d --no-build --pull never app');
 const all=activate({COMPOSE_FILE:'compose.yaml:custom.yaml'},true,false,true,true,true,true);
 assert.equal(all.status,0,all.stderr);
 assert.equal(all.calls.at(-1),'compose -f compose.yaml -f custom.yaml -f compose.inquiry-sync.yaml -f compose.employee-assistant.yaml -f compose.best-tracking.yaml -f compose.exchangerate.yaml -f compose.feishu.yaml up -d --no-build --pull never app');
});

test('千易凭据挂载兼容已有服务，未配置时不启用',()=>{
 const r=activate({},false,false,false,false,false,false,true);assert.equal(r.status,0,r.stderr);assert.equal(r.calls.at(-1),'compose -f compose.yaml -f compose.qianyi.yaml up -d --no-build --pull never app');
 const all=activate({},false,false,false,false,false,true,true);assert.equal(all.status,0,all.stderr);assert.equal(all.calls.at(-1),'compose -f compose.yaml -f compose.feishu.yaml -f compose.qianyi.yaml up -d --no-build --pull never app');
});
