import test from 'node:test';
import assert from 'node:assert/strict';
import {systemFixture,svc} from './system-fixture.mjs';

const warehouse=(extra={})=>({site:'印尼',channel:'TikTok',code:'YN001',name:'印尼TK发货仓',capacityQty:0,active:true,...extra});

test('越南仓复用印尼仓编码时明确提示冲突，改为未占用编码后可保存',async()=>{
  const f=systemFixture();
  try {
    await svc.saveWarehouse(f.users.admin,warehouse());
    await assert.rejects(svc.saveWarehouse(f.users.admin,warehouse({site:'越南',code:' yn001 ',name:'越南TikTok仓'})),error=>{
      assert.equal(error.status,409);assert.match(error.message,/YN001.*印尼.*TikTok.*印尼TK发货仓/);
      assert.equal(svc.errorResponse(error).status,409);return true;
    });
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM warehouses').get().n,1);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM audit_logs WHERE entity_type='warehouse'").get().n,1);
    const saved=await svc.saveWarehouse(f.users.supply,warehouse({site:'越南',code:'VN001',name:'越南TikTok仓'}));
    assert.equal(saved.status,200);assert.equal(f.sqlite.prepare("SELECT code FROM warehouses WHERE site='越南'").get().code,'VN001');
    await assert.rejects(svc.saveWarehouse(f.users.sales,warehouse({code:'NOACCESS'})),{status:403});
  } finally {f.sqlite.close();}
});

test('仓库更新允许保留自身编码，停用仓库的编码也不可被其他仓复用',async()=>{
  const f=systemFixture();
  try {
    const {id}=await (await svc.saveWarehouse(f.users.admin,warehouse())).json();
    await svc.saveWarehouse(f.users.admin,warehouse({id,name:'印尼仓新名称',active:false}));
    await assert.rejects(svc.saveWarehouse(f.users.admin,warehouse({site:'越南',name:'越南仓'})),{status:409});
    assert.equal(f.sqlite.prepare('SELECT name FROM warehouses WHERE id=?').get(id).name,'印尼仓新名称');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM warehouses').get().n,1);
  } finally {f.sqlite.close();}
});

test('并发新增相同仓库编码只保存一次，后到的写入返回可读的409而非系统异常',async()=>{
  const f=systemFixture();
  try {
    const result=await Promise.allSettled([
      svc.saveWarehouse(f.users.admin,warehouse()),
      svc.saveWarehouse(f.users.supply,warehouse({site:'越南',name:'越南仓'}))
    ]);
    assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
    const rejected=result.find(r=>r.status==='rejected');assert.equal(rejected.reason.status,409);assert.match(rejected.reason.message,/仓库编码.*YN001.*已/);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM warehouses').get().n,1);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM audit_logs WHERE entity_type='warehouse'").get().n,1);
  } finally {f.sqlite.close();}
});
