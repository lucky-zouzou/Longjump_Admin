import test from 'node:test';
import assert from 'node:assert/strict';
import {qianyiSkuMatcher,resolveQianyiRows,qianyiMatchingReport} from '../lib/qianyi-matching.mjs';
test('exact match wins; case fallback must be unique; suffixes and typos never guessed',()=>{
 const m=qianyiSkuMatcher([{sku:'BAG-A'},{sku:'Bag-A'},{sku:'H001-HighclassGrey-M-SJ'}]);
 assert.equal(m('BAG-A').method,'exact');assert.equal(m('bag-a').method,'ambiguous');assert.equal(m('bag-a').sku,null);
 assert.equal(m('H001-HIGHCLASSGREY-M-SJ').sku,'H001-HighclassGrey-M-SJ');
 for(const s of ['H001-HIGHCLASSGREY-M','H001-HIGHCLASSGRAY-M-SJ','H001 HIGHCLASSGREY M SJ'])assert.equal(m(s).method,'missing');
});
test('canonical rows combine only the same currency; missing money remains missing',()=>{
 const m=qianyiSkuMatcher([{sku:'BAG-A'}]);const result=resolveQianyiRows([{sku:'bag-a',qty:2,currency:'MYR',amount:20},{sku:'BAG-A',qty:1,currency:'MYR',amount:null},{sku:'Bag-A',qty:1,currency:'CNY',amount:10}],m);
 assert.deepEqual(result.rows,[{sku:'BAG-A',qty:3,currency:'MYR',amount:null},{sku:'BAG-A',qty:1,currency:'CNY',amount:10}]);assert.equal(result.unresolved.length,0);
});
test('matching report includes all unmatched source rows and distinguishes shipped unknown products',()=>{
 const d=[{groups:[{site:'印尼',channel:'TikTok',rows:[{sku:'bag-a',qty:2},{sku:'UNKNOWN',qty:3}]}]}];
 const r=qianyiMatchingReport([{sku:'BAG-A'}],[{sku:'BAG-A',title:'包'},{sku:'OLD',title:'旧品'}],d);
 assert.deepEqual([r.total,r.exact,r.case,r.unresolved,r.orderUnresolved],[4,1,1,2,1]);assert.equal(r.rows[0].sourceSku,'UNKNOWN');assert.deepEqual(r.rows[0].groups,['印尼 / TikTok']);
});
