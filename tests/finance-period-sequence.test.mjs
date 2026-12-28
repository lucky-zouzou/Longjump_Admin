import test from 'node:test';
import assert from 'node:assert/strict';
import {workplaceFixture} from './workplace-fixture.mjs';
import {mutateFinanceLedger,readFinanceLedger} from '../lib/finance-ledger.mjs';
import {financePeriodSequence} from '../lib/finance-periods.mjs';

test('后月例外关账不能跳过前月服务应付或预结，原单可继续独立复核，空月无需伪造业务',async t=>{
 const f=await workplaceFixture();t.after(()=>f.sqlite.close());
 const {admin,finance,finance2}=f.users;
 const read=month=>readFinanceLedger(f.db,admin,{view:'period',compact:'1',month});
 const submit=(month,p)=>mutateFinanceLedger(f.db,admin,{month,revision:0,evidence:'TEST确认',...p});
 const close=async(month,revision=0)=>{
  const view=await read(month);
  return submit(month,{action:'close',revision,reviewVersion:view.version,exceptionKeys:view.preview.quality.checks.filter(c=>c.blocking&&c.count).map(c=>c.key),exceptionReason:'TEST仅确认该月清单'});
 };
 const bill={action:'document',kind:'supplier_bill',billType:'service',businessKey:'TEST-SERVICE',revision:0,businessDate:'2026-02-10',site:'印尼',channel:'TikTok',currency:'CNY',counterparty:'TEST service vendor',amount:100,reference:'TEST invoice',evidence:'TEST invoice document',reason:'TEST evidence',unitId:'ID',category:'office',serviceFrom:'2026-02-01',serviceTo:'2026-02-28',dueDate:'2026-03-10',contractReference:'TEST contract',acceptanceEvidence:'TEST accepted'};
 await mutateFinanceLedger(f.db,finance,bill);
 const prior=(await read('2026-03')).sequence;
 assert.equal(prior.priorMonth,'2026-02');
 assert.deepEqual(prior.pendingBills,[{key:bill.businessKey,handler:finance.name,reason:'待另一位财务复核'}]);
 await assert.rejects(close('2026-03'),/2026-02/);
 await submit('2026-02',{action:'preclose'});
 await assert.rejects(close('2026-03'),/2026-02/);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM finance_period_events WHERE status='closed'").get().n,0);
 await mutateFinanceLedger(f.db,finance2,{action:'serviceReview',businessKey:bill.businessKey,revision:1,reason:'独立核实'});
 await close('2026-02',1);
 assert.equal((await read('2026-04')).sequence.priorMonth,null);
 await close('2026-04');
 assert.equal((await read('2026-03')).sequence.lockedBy,'2026-04');
 await assert.rejects(submit('2026-03',{action:'preclose'}),/2026-04/);
 await submit('2026-04',{action:'reopen',revision:1});
 assert.equal((await read('2026-03')).sequence.lockedBy,null);
 assert.equal((await financePeriodSequence(f.db,'2026-05','2026-02')).priorMonth,'2026-04');
});

test('仅有前月预结也必须按月确认，可继续保存后月预结',async t=>{
 const f=await workplaceFixture();t.after(()=>f.sqlite.close());
 for(const month of ['2026-01','2026-02'])await mutateFinanceLedger(f.db,f.users.finance,{action:'preclose',month,revision:0,evidence:'TEST预结'});
 await assert.rejects(mutateFinanceLedger(f.db,f.users.admin,{action:'close',month:'2026-02',revision:1,evidence:'TEST关账'}),/2026-01/);
});
