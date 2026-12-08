import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {withReadSnapshot} from '../scripts/sqlite-read-snapshot.mjs';

test('release evidence stays consistent while another connection synchronizes data',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'release-snapshot-'));
  const path=join(dir,'business.sqlite'),writer=new DatabaseSync(path);
  writer.exec('PRAGMA journal_mode=WAL; CREATE TABLE clock(version INTEGER); INSERT INTO clock VALUES(1)');
  const reader=new DatabaseSync(path,{readOnly:true});
  const version=()=>reader.prepare('SELECT version FROM clock').get().version;
  try{
    await withReadSnapshot(reader,async()=>{
      assert.equal(version(),1);
      await Promise.resolve();
      writer.exec('UPDATE clock SET version=2');
      assert.equal(version(),1);
    });
    assert.equal(version(),2);
    await assert.rejects(withReadSnapshot(reader,async()=>{
      assert.equal(version(),2);
      writer.exec('UPDATE clock SET version=3');
      throw Error('report failed');
    }),/report failed/);
    assert.equal(version(),3);
  }finally{reader.close();writer.close();rmSync(dir,{recursive:true,force:true});}
});

test('deployment fails when readiness or SSH fails even if tee succeeds',()=>{
  const workflow=readFileSync(new URL('../.github/workflows/deploy.yml',import.meta.url),'utf8');
  const body=workflow.match(/- name: Verify business release readiness\n[\s\S]*?run: \|\n([\s\S]*?)\n {6}- name:/)[1].replace(/^ {10}/gm,'');
  const dir=mkdtempSync(join(tmpdir(),'release-pipeline-'));
  try{
    for(const status of [0,1,255]){
      const result=spawnSync('/bin/bash',['-e','-c',`ssh(){ printf '%s\\n' '{"release":"test"}'; return ${status}; }\n${body}`],{env:{...process.env,RUNNER_TEMP:dir,GITHUB_STEP_SUMMARY:join(dir,'summary')}});
      assert.equal(result.status,status===0?0:status);
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
