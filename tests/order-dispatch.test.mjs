import test from 'node:test';
import assert from 'node:assert/strict';
import {canIssueNotice, dispatchByProduction, noticeStep} from '../lib/order-dispatch.mjs';
import {changeDispatch, issueDispatchNotice, readFactoryDocuments} from '../lib/factory-documents.mjs';
import {uploadFactoryFile} from '../lib/factory-document-files.mjs';
import {today} from '../lib/purchase-documents.mjs';
import {svc} from './system-fixture.mjs';
import {dispatchImportFixture} from './dispatch-import-fixture.mjs';

const admin = {role:'管理员', id:'admin'};
const supply = {role:'供应链', id:'supply'};
const factory = {role:'工厂', id:'factory'};
const otherSupply = {...supply, id:'other-supply'};
const otherFactory = {...factory, id:'other-factory'};
const order = {
  id:'PO-1', productionId:'MO-1', supplyUserId:supply.id, supplyName:'采购甲', factoryOperatorName:'经办乙',
  available:[{itemId:'A', available:0}, {itemId:'B', available:6}]
};
const notice = {
  id:'N-1', production_order_id:order.productionId, purchase_order_id:order.id,
  supply_user_id:supply.id, factory_user_id:factory.id, created_by:supply.id,
  status:'issued', approval_status:'approved'
};

test('按生产单与采购单双重绑定，忽略不匹配、无生产单及已结转记录', () => {
  const closed = {...order, id:'PO-2', productionId:'MO-2', historicalClosedAt:'2026-12-01'};
  const other = {...order, id:'PO-3', productionId:'MO-3'};
  const data = {
    orders:[closed,order,other,{...order,productionId:null}],
    notices:[
      notice,
      {...notice,id:'cross-purchase',purchase_order_id:other.id},
      {...notice,id:'cross-production',production_order_id:other.productionId},
      {...notice,id:'missing',production_order_id:'MO-4'},
      {...notice,id:'closed',production_order_id:closed.productionId,purchase_order_id:closed.id}
    ]
  };
  const index = dispatchByProduction(admin,data);
  assert.equal(index.size,2);
  assert.deepEqual(index.get(order.productionId).steps.map(s=>s.notice.id),[notice.id]);
  assert.deepEqual(index.get(other.productionId).steps,[]);
  assert.equal(canIssueNotice(admin,closed),false);
  assert.equal(dispatchByProduction({role:'财务'},data).size,0);
  assert.equal(dispatchByProduction(admin,null).size,0);
});

test('只允许指定供应链或管理员发起，全部预占后没有新发货入口', () => {
  for (const actor of [supply,admin]) {
    assert.equal(canIssueNotice(actor,order),true);
    assert.equal(canIssueNotice(actor,{...order,available:[{itemId:'A',available:0}],remainingToShip:100}),false);
  }
  for (const actor of [factory,otherSupply,{role:'运营',id:supply.id}]) assert.equal(canIssueNotice(actor,order),false);
  assert.equal(canIssueNotice({role:'供应链'},{...order,supplyUserId:undefined}),false);
});

test('未指派采购负责人时管理员也不能代提，已取消的采购单或生产单不再操作', () => {
  const unassigned = {...order,supplyUserId:null,supplyName:null};
  for (const actor of [admin,supply]) {
    assert.equal(canIssueNotice(actor,unassigned),false);
    for (const patch of [{status:'cancelled'},{productionStatus:'cancelled'}]) {
      const cancelled = {...order,...patch};
      assert.equal(canIssueNotice(actor,cancelled),false);
      const index = dispatchByProduction(actor,{orders:[cancelled],notices:[{...notice,approval_status:'pending'}]});
      assert.equal(index.has(cancelled.productionId),false);
    }
  }
});

test('审核、装箱、复核、转运分别校验岗位和经办人，历史、关闭和已转运通知不再显示操作', () => {
  const pending = {...notice,approval_status:'pending'};
  const review = {...notice,status:'packing_submitted'};
  const confirmed = {...notice,status:'confirmed'};
  const whoCan = n => [admin,supply,otherSupply,factory,otherFactory,{role:'海运',id:'sea'}]
    .filter(actor=>noticeStep(actor,n)?.allowed).map(actor=>actor.id);
  assert.deepEqual(whoCan(pending),[admin.id]);
  assert.deepEqual(whoCan(notice),[factory.id]);
  assert.deepEqual(whoCan(review),[admin.id,supply.id]);
  assert.deepEqual(whoCan(confirmed),[admin.id,supply.id]);
  assert.equal(noticeStep(factory,pending),null);
  assert.equal(noticeStep(otherFactory,notice),null);
  assert.match(noticeStep(factory,{...notice,packing:{returnReason:'附件不清晰'}}).next,/补正/);
  for (const patch of [
    {status:'cancelled'}, {status:'cancelled',approval_status:'rejected'}, {status:'linked'},
    {status:'confirmed',transport_batch_id:'TR-1'}, {historicalClosedAt:'2026-12-01'}
  ]) {
    for (const actor of [admin,supply,factory]) assert.equal(noticeStep(actor,{...notice,...patch}),null);
  }
});

test('同一生产单两个渠道并行通知，独立审核、实发、复核、转运只处理选中单据', async t => {
  const f = await dispatchImportFixture({separate:true});
  t.after(()=>f.sqlite.close());
  const {admin,supply,supply2} = f.users;
  const [first,second] = f.orders;
  const itemId = f.sqlite.prepare('SELECT id FROM series_production_order_items WHERE production_order_id=?').get(first.id).id;
  const view = async actor => dispatchByProduction(actor,await readFactoryDocuments(f.db,actor));
  const row = async actor => (await view(actor)).get(first.id);
  const actions = async actor => (await row(actor)).steps.filter(step=>step.allowed).map(step=>[step.notice.id,step.mode]);
  const issue = (actor,warehouseId,qty) => issueDispatchNotice(f.db,actor,{
    ...f.row(),productionOrderId:first.id,noticeNo:'NOTICE-'+warehouseId,warehouseId,items:[{itemId,qty}]
  });
  const tk = await issue(supply,'IMPORT-TK',6);
  const partial = await row(supply);
  assert.equal(partial.available,4);
  assert.equal(partial.byItem.get(itemId),4);
  assert.equal(partial.canIssue,true);
  const sh = await issue(admin,'IMPORT-SH',4);
  const full = await row(admin);
  assert.equal(full.available,0);
  assert.equal(full.canIssue,false);
  assert.equal(full.steps.length,2);
  assert.match(full.steps.find(s=>s.notice.id===sh.id).next,/其他管理员/);
  assert.deepEqual(await actions(admin),[[tk.id,'approve']]);
  assert.deepEqual((await row(f.factory)).steps,[]);
  const untouched = (await view(supply)).get(second.id);
  assert.equal(untouched.available,10);
  assert.deepEqual(untouched.steps,[]);

  const approve = noticeId => changeDispatch(f.db,admin,{action:'reviewNotice',noticeId,version:1,decision:'approve',reason:'核对发货站点及份额'});
  await assert.rejects(approve(sh.id),e=>e.status===403);
  await approve(tk.id);
  assert.deepEqual(await actions(f.factory),[[tk.id,'packing']]);
  assert.deepEqual(await actions(admin),[]);
  const proof = await uploadFactoryFile(f.db,{async put(){},async delete(){}},f.factory,{
    noticeId:tk.id,file:new File(['%PDF-1.7\nsigned'],'signed.pdf',{type:'application/pdf'})
  });
  await changeDispatch(f.db,f.factory,{
    action:'submitPacking',noticeId:tk.id,version:2,number:'PACK-TK',shippedDate:today(),
    shipper:'测试发货员',inspector:'测试质检员',trackingNo:'TRACK-1',shippedConfirmed:true,proofIds:[proof.id],
    rows:[{itemId,pcsPerCarton:6,cartons:1,cartonStart:1,length:50,width:30,height:20}]
  });
  assert.deepEqual(await actions(supply),[[tk.id,'review']]);
  assert.deepEqual(await actions(supply2),[]);
  assert.deepEqual(await actions(f.factory),[]);
  await changeDispatch(f.db,supply,{action:'reviewPacking',noticeId:tk.id,version:3,decision:'confirm',reason:'清单与实际发货相符'});
  assert.deepEqual(await actions(supply),[[tk.id,'transport']]);
  assert.deepEqual(await actions(admin),[[tk.id,'transport']]);
  assert.deepEqual(await actions(supply2),[]);
  assert.equal((await row(supply)).available,0);
  await changeDispatch(f.db,admin,{action:'cancelNotice',noticeId:sh.id,version:1,reason:'取消另一渠道的通知'});
  const remaining = await row(supply);
  assert.equal(remaining.available,4);
  assert.equal(remaining.canIssue,true);
  assert.deepEqual(remaining.steps.map(s=>s.notice.id),[tk.id]);

  const now = new Date().toISOString();
  f.sqlite.prepare("INSERT INTO users(id,email,name,role,created_at,updated_at) VALUES('sea','sea@example.test','海运','海运',?,?)").run(now,now);
  f.sqlite.prepare("INSERT INTO business_partners(id,type,code,name,assigned_user_id,created_at,updated_at) VALUES('carrier','carrier','SEA','测试承运商','sea',?,?)").run(now,now);
  svc.setActor(supply);
  const response = await svc.POST(new Request('http://localhost/api/system',{
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'createTransportBatch',noticeId:tk.id,noticeVersion:4,batchNo:'TR-TEST-1',carrierName:'测试承运商'})
  }));
  assert.equal(response.status,200,JSON.stringify(await response.json()));
  const shipped = await row(supply);
  assert.deepEqual(shipped.steps,[]);
  assert.equal(shipped.available,4,'转海运后按实际发运扣一次，原通知不再预占');
  assert.equal(shipped.byItem.get(itemId),4);
});
