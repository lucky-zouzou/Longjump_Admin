import test from 'node:test';
import assert from 'node:assert/strict';
import {forecastDates} from '../lib/forecast-calendar.mjs';
import {datedDemand} from '../lib/supply-diagnostics.mjs';
import {projectInventory} from '../lib/inventory-projection.mjs';
import {preloadModule} from '../lib/preload-module.mjs';

test('calendar reuse preserves leap years, month boundaries and fractional horizon semantics',()=>{
 for(const date of ['2024-02-28','2026-12-31','2027-01-01'])for(const length of [0,1,30,63,730,7.5])for(const start of [0,1]){
  const expected=Array.from({length},(_,i)=>new Date(Date.parse(date)+(i+start)*86400000).toISOString().slice(0,10));
  assert.deepEqual(forecastDates(date,length,start),expected);
 }
 const dates=forecastDates('2026-12-31',3);assert.throws(()=>dates.push('changed'));
 assert.deepEqual(forecastDates('2026-12-31',3),['2026-12-31','2027-01-01','2027-01-02']);
});

test('shared dates do not share demand, campaign settings or stock between calculations',()=>{
 const first=datedDemand(3,{campaign_start:'2027-01-01',campaign_end:'2027-01-02',campaign_factor:2},3,'2026-12-31');
 assert.deepEqual(first.map(r=>r.demand),[6,6,3]);first[0].demand=999;
 assert.deepEqual(datedDemand(5,{},3,'2026-12-31').map(r=>r.demand),[5,5,5]);
 const a=projectInventory({currentQty:2,dailyDemand:3,horizonDays:3,asOf:'2026-12-31'});
 const b=projectInventory({currentQty:20,dailyDemand:1,horizonDays:3,asOf:'2026-12-31'});
 assert.equal(a.firstShortageDate,'2027-01-01');assert.equal(b.firstShortageDate,null);assert.equal(b.curve.at(-1).closingQty,17);
});

test('navigation preload and render share one request; a failed preload can retry',async()=>{
 let calls=0,resolve;const read=preloadModule(()=>{calls++;return new Promise(r=>resolve=r);});
 const a=read(),b=read();await Promise.resolve();assert.equal(calls,1);assert.equal(a,b);
 const loadedModule={default:'TEST'};resolve(loadedModule);assert.equal(await a,loadedModule);assert.equal(await read(),loadedModule);assert.equal(calls,1);
 let attempts=0;const retry=preloadModule(async()=>{if(++attempts===1)throw Error('offline');return loadedModule;});
 await assert.rejects(retry(),/offline/);assert.equal(await retry(),loadedModule);assert.equal(attempts,2);
});
