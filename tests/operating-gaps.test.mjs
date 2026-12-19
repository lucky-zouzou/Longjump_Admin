import test from 'node:test';
import assert from 'node:assert/strict';
import {operatingGaps,aggregate,valueKeys} from '../lib/operating-finance-model.mjs';
import {releaseGaps} from '../scripts/release-gaps.mjs';

const complete=Object.fromEntries(valueKeys.map(k=>[k,0]));
const base={name:'private-shop-name',skus:[],estimate:complete,actual:complete,expectedDays:14,missingDates:[],closingBasis:{ready:true}};
test('shop drill-down keeps confirmed zeros, explains missing inputs and separates figures from closing review',()=>{
 const affected={...base,id:'private-1',missingDates:['2026-12-02','2026-12-03'],estimate:{...complete,product:null,ads:null}};
 const review={...base,id:'private-2',closingBasis:{ready:false}};
 const rows=[affected,review];
 const groups=operatingGaps(rows,'estimate');
 assert.deepEqual(groups.map(g=>g.key),['salesDays','product','ads']);
 assert(groups.every(g=>g.shops.length===1&&g.shops[0]===affected));
 assert.equal(aggregate(rows,'estimate').complete,1);
 assert.equal(aggregate(rows,'actual').complete,2);
 assert.deepEqual(operatingGaps([review],'actual').map(g=>g.key),['review']);
 assert.deepEqual(operatingGaps([base],'actual'),[]);
 assert.deepEqual(operatingGaps([],'estimate'),[]);
});

test('readiness emits category counts only, including unverified scope, changed basis and unknown treasury issues',()=>{
 const report={from:'2026-12-01',to:'2026-12-14',rows:[base,
  {...base,expectedDays:0,actualStale:true,closingBasis:{ready:false},actual:{...complete,revenue:12345678,other:null}}]};
 const result=releaseGaps(report,[{key:'treasury:accounts'},{key:'treasury:withdrawal:private-withdrawal',issue:'private'},
  {key:'treasury:withdrawal:private-number'},{key:'treasury:private-new'}]);
 assert.equal(result.readyToClose,1);
 assert.deepEqual(result.actual,{scope:1,other:1,changed:1});
 assert.deepEqual(result.treasury,{accounts:1,withdrawal:2,other:1});
 assert.doesNotMatch(JSON.stringify(result),/private|12345678/);
});
