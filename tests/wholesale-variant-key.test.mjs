import test from 'node:test';
import assert from 'node:assert/strict';
import {wholesaleVariantKey,wholesaleVariantColor} from '../lib/wholesale-price-model.mjs';

const key=sku=>wholesaleVariantKey({sku});
const color=sku=>wholesaleVariantColor({sku});

test('相同完整款号和规格跨生产系列归组，颜色单独取值并统一大小写',()=>{
 const a={sku:'B00101-1-BLACK-L',product_series:'系列甲',name:'手提包'};
 const b={sku:'b00101-1-Beige-l',product_series:'系列乙',name:'单肩包'};
 const group=wholesaleVariantKey(a);
 assert.ok(group);
 assert.equal(group,wholesaleVariantKey(b));
 assert.equal(group,wholesaleVariantKey({sku:'B00101-1-Coffee-L',product_series:'待归类'}));
 assert.equal(group,key(' B00101-1-MOCHA-L '));
 assert.equal(wholesaleVariantColor(a),'BLACK');
 assert.equal(wholesaleVariantColor(b),'BEIGE');
 assert.equal(color('b00101-1-bLaCk-l'),'BLACK');
 assert.equal(color('H001-HighclassGrey-M-SJ'),'HIGHCLASSGREY');
});

test('款号的数字段、分隔符和前导零不可省略，名称、生产系列不能代替款号',()=>{
 const anchor={sku:'DS-13-BEIGE-S',product_series:'同一系列',name:'同名包'};
 const group=wholesaleVariantKey(anchor);
 assert.ok(group);
 assert.equal(group,key('ds-13-Black-S'));
 assert.equal(color(anchor.sku),'BEIGE');
 for(const sku of ['DS-1-BLACK-S','DS-013-BLACK-S','DS-13-1-BLACK-S','DS13-BLACK-S','XX-13-BLACK-S','DS-13-BLACK-M']){
  assert.ok(key(sku),sku);
  assert.notEqual(group,wholesaleVariantKey({...anchor,sku}),sku);
 }
 assert.notEqual(key('B00101-1-BLACK-L'),key('B00101-2-RED-L'));
 assert.notEqual(key('H001-LIGHT-BLUE-M'),key('H001-DARK-BLUE-M'));
});

test('复合规格完整保留，XS-S、XS-SJ 均不并入 XS 或 S',()=>{
 const sizes=['XXXS','XXS','XS','S','M','L','XL','XXL','XXXL','F','FREE','MINI','XS-S','XS-SJ','M-SJ'];
 const groups=sizes.map(size=>{
  const sku='H028-4-MOCHA-'+size;
  assert.ok(key(sku),sku);
  assert.equal(color(sku),'MOCHA');
  assert.equal(key(sku),key('h028-4-ArmyGreen-'+size.toLowerCase()));
  return key(sku);
 });
 assert.equal(new Set(groups).size,sizes.length);
});

test('纯字母款号、纯数字款号和新颜色可识别，非标准编码留给单款核价',()=>{
 for(const style of ['OSLO','20500','1176B-001','GY202601']){
  const sku=style+'-Mulberry-F';
  assert.equal(color(sku),'MULBERRY');
  assert.ok(key(sku));
  assert.equal(key(sku),key(style+'-RED-F'));
 }
 for(const sku of [undefined,null,45,[],{},'','1175-001','BAG-BLACK','BAG-01-L','BAG-B2-L','BAG-UNKNOWN-L','BAG-NA-S','BAG-XL-L',
  'BAG-XS-S','BAG-BLACK-XL-S','BAG-BLACK-ONE','BAG-BLACK-XS-SJ-2','BAG--RED-M','BAG-RED--L','-RED-M','BAG-RED M','BAG_01-RED-M','BAG-红-L']){
  const product={sku,name:'B00101-1-BLACK-L',product_series:'系列甲',color:'BLACK',specification:'L'};
  assert.equal(wholesaleVariantKey(product),null,String(sku));
  assert.equal(wholesaleVariantColor(product),null,String(sku));
 }
});
