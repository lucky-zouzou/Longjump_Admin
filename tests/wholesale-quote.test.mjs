import test from 'node:test';
import assert from 'node:assert/strict';
import {unzipSync} from 'fflate';
import {fixture} from './fixtures.mjs';
import {indonesiaDate, readWholesaleQuote, mutateWholesale} from '../lib/wholesale.mjs';
import {readCatalog} from '../lib/wholesale-catalog.mjs';
import {canQuote, changeQuoteSelection, selectedQuote, withQuotePhotos} from '../lib/wholesale-quote.mjs';
import {quotePackage} from '../lib/wholesale-quote-export.mjs';

test('线下报价沿用批发站点和开单权限，只取最新标准价与精确 SKU 主图，撤价不回退',async t=>{
  const f=fixture();
  t.after(()=>f.sqlite.close());
  const {db,users,sqlite}=f;
  const insert=sqlite.prepare(`INSERT INTO product_profile_files(id,sku,object_key,sha256,name,content_type,size,actor_id,actor_name,created_at)
    VALUES(?,?,'private/'||?,?,'internal.jpg','image/jpeg',50,'supply-1','TEST',?)`);
  for (const [id,time] of [['old','2026-01-01'],['new','2026-02-01']])
    insert.run(id,'BAG-B',id,id,time);
  for(const actor of [users.malaysia,users.supply,users.finance])
    await assert.rejects(readWholesaleQuote(db,actor),e=>e.status===403);
  const date=indonesiaDate();
  for(const actor of [users.sales,users.indonesia,users.admin]){
    const snapshot=await readWholesaleQuote(db,actor);
    assert.deepEqual(snapshot,{date,actorId:actor.id,products:['BAG-A','BAG-B'].map((sku,i)=>({
      sku,name:sku,version:1,standardPrice:100000,validUntil:'2099-12-31',photoId:i?'new':null
    }))});
  }
  const before=await readCatalog(db,users.sales);
  const selected=changeQuoteSelection(new Map(),before.products,true,date);
  await mutateWholesale(db,users.admin,{action:'priceWithdraw',sku:'BAG-A',priceVersion:1,reason:'TEST 核价调整',operationId:crypto.randomUUID()});
  const fresh=await readWholesaleQuote(db,users.sales);
  assert.deepEqual(fresh.products.map(p=>p.sku),['BAG-B']);
  assert.deepEqual(selectedQuote(fresh,selected,users.sales.id),{rows:[],changed:['BAG-A']});
  assert.throws(()=>selectedQuote(fresh,selected,users.sales2.id),/quote_unavailable/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM wholesale_orders').get().n,0);
});

test('跨页勾选与清除互不覆盖，收口到有效报价，价格更新后必须重新选择',()=>{
  const date='2026-12-15';
  const p=(sku,price={})=>({sku,price:{status:'published',version:1,standardPrice:230400,validUntil:date,...price}});
  const long=p('002',{validUntil:null,longTerm:true}), inactive=['expired','withdrawn','unpriced'].map(s=>p(s,{status:s}));
  assert.ok(!canQuote(p('001',{validUntil:'2026-12-14'}),date));
  assert.ok(!canQuote(p('001',{standardPrice:0}),date));
  const page1=changeQuoteSelection(new Map(),[long,...inactive,p('001')],true,date);
  const page2=changeQuoteSelection(page1,[p('041')],true,date);
  assert.deepEqual([...page2.keys()],['002','001','041']);
  assert.deepEqual([...changeQuoteSelection(page2,[long,p('001')],false,date).keys()],['041']);
  const updated=changeQuoteSelection(page2,[p('041',{version:2})],true,date);
  assert.equal(updated.get('041'),1);
  const latest={actorId:'S',date,products:['041','001','002'].map(sku=>({sku,name:'商品',version:sku==='041'?2:1,
    standardPrice:230400,validUntil:sku==='002'?null:date,photoId:sku,minimumPrice:1000,cost:'private'}))};
  assert.deepEqual(selectedQuote(latest,updated,'S'),{rows:[],changed:['041']});
  const clean=selectedQuote(latest,page1,'S').rows;
  assert.deepEqual(clean.map(row=>row.sku),['002','001']);
  assert.doesNotMatch(JSON.stringify(clean),/minimumPrice|cost|private|version/);
});

test('按 SKU 保持勾选顺序，限制并发，区分无图和读取失败，打包文件名安全且唯一',async()=>{
  const source=['A/B','A:B','../x','甲','005','006'].map((sku,i)=>({sku,name:sku,standardPrice:100+i,validUntil:null,photoId:i===3?null:i+1}));
  const ticks=[];
  let running=0,max=0;
  const rows=await withQuotePhotos(source,async id=>{
    running++;
    max=Math.max(max,running);
    await new Promise(r=>setTimeout(r,10-id));
    running--;
    return Uint8Array.of(255,216,255,id,255,217);
  },n=>ticks.push(n));
  assert.equal(max,3);
  assert.deepEqual(ticks,[1,2,3,4,5,6]);
  assert.deepEqual(rows.map(p=>p.photo?.[3]),[1,2,3,undefined,5,6]);
  assert.ok(rows.every(p=>!('photoId' in p)));
  const zip=unzipSync(quotePackage(rows,{date:'2026-12-15',language:'id'},'TEST'));
  assert.equal(Object.keys(zip).length,6);
  assert.ok(zip['TEST.xlsx']);
  assert.deepEqual(zip['SKU/001-A_B.jpg'],rows[0].photo);
  assert.deepEqual(zip['SKU/002-A_B.jpg'],rows[1].photo);
  assert.ok(Object.keys(zip).every(name=>!name.includes('../')));
  await assert.rejects(withQuotePhotos(source,async()=>{throw Error('403');},()=>{}),/403/);
});
