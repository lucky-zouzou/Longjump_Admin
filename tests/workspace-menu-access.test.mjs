import test from 'node:test';
import assert from 'node:assert/strict';
import {systemFixture,svc} from './system-fixture.mjs';
import {marketingSamplesFixture} from './marketing-samples-fixture.mjs';
import {configurePilot,pilotSettings,readPilot} from '../lib/agent-pilot.mjs';
import {costAccess} from '../lib/cost-profit.mjs';
import {workspaceNavigation,searchWorkspaceEntries} from '../lib/workspace-navigation.mjs';

async function menu(user,module='attendance'){
  svc.setActor(user);
  const r=await svc.GET(new Request('https://example.test/api/system?navigation=page&module='+module));
  assert.equal(r.status,200);
  const {actor,menuAccess}=await r.json();
  assert.deepEqual(actor,user);
  return workspaceNavigation(actor,[],menuAccess).flatMap(a=>a.entries.map(e=>e.id));
}

test('未开通成本账册时只隐藏该入口，授权、撤销与接口同步，商品和财务其它入口不受影响',async()=>{
  const f=systemFixture();
  try{
    for(const u of [f.users.supply,f.users.indonesia,f.users.finance]){
      const initial=await menu(u,'cost-profit');
      assert(!initial.includes('cost-profit:evidence'));
      assert(initial.includes(u.role==='供应链'?'cost-profit:information':'cost-profit:products'));
      if(u.role==='财务')assert(initial.includes('cost-profit:finance'));
      await assert.rejects(costAccess(f.db,u),{status:403});
      f.sqlite.prepare('INSERT INTO cost_access VALUES(?,1,0,0)').run(u.id);
      assert((await menu(u)).includes('cost-profit:evidence'));
      assert.equal((await costAccess(f.db,u)).canWrite,false);
      f.sqlite.prepare('DELETE FROM cost_access WHERE user_id=?').run(u.id);
      assert(!(await menu(u)).includes('cost-profit:evidence'));
    }
    assert((await menu(f.users.admin)).includes('cost-profit:evidence'));
  }finally{f.sqlite.close();}
});

test('经营巡检按账号和试点店铺显示，配置前保留管理员入口，配置后区分参与人员',async()=>{
  const f=marketingSamplesFixture(systemFixture());
  try{
    const visible=async u=>(await menu(u,'agent-pilot')).includes('agent-pilot:');
    assert(await visible(f.users.admin));
    assert(!await visible(f.users.bd));
    assert.equal(searchWorkspaceEntries(workspaceNavigation(f.users.bd,[],{canViewPilot:false}),'经营巡检').length,0);
    await configurePilot(f.db,f.users.admin,{version:(await pilotSettings(f.db)).version,creatorScopeId:'sample-scope',supplyOwnerId:f.users.supply.id,prioritySkus:['BAG-A'],dailyTime:'10:00',scopeVerified:true,exclusiveConfirmed:true,enabled:true,reason:'测试单店入口'});
    for(const u of [f.users.supply,f.users.supply2,f.users.bd,f.users.other,f.users.indonesia,f.users.finance]){
      const access=await readPilot(f.db,u).then(()=>true,err=>{assert.equal(err.status,403);return false;});
      assert.equal(await visible(u),access,u.id);
    }
    assert(await visible(f.users.supply));
    assert(!await visible(f.users.supply2));
  }finally{f.sqlite.close();}
});
