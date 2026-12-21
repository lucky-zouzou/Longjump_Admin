import assert from 'node:assert/strict';
import test from 'node:test';
import {answerEmployee, answerWithKnowledge} from '../lib/employee-assistant.mjs';
import {builtinGuides, findGuide, guidesFor} from '../lib/employee-guides.mjs';
import {guideQuestion} from '../lib/employee-voice.mjs';
import {fixture} from './fixtures.mjs';

const actor=(role,options={})=>({id:'guide-fixture',role,site:'印尼',channel:'TikTok',...options});
const match=(role,q)=>findGuide(q,guidesFor(actor(role)))?.id;

test('新手册按完整办理目的匹配，保留原有菜单问法及私有手册标题',()=>{
  assert.equal(new Set(builtinGuides.map(g=>g.id)).size,builtinGuides.length);
  for(const g of builtinGuides){
    assert.equal(findGuide(guideQuestion(g.title),builtinGuides)?.id,g.id);
  }
  const privateGuide={title:'批发价格例外审批说明',id:'private-rule',page:'wholesale',keywords:['例外审批'],roles:['管理员']};
  const admin=guidesFor(actor('管理员',{handbook:{guides:[privateGuide]}}));
  assert.equal(findGuide(privateGuide.title,admin).id,privateGuide.id);
  for(const [role,question,id] of [
    ['运营','千易同步后每天还要交日报吗','sales-import'],
    ['管理员','销售每个月的任务从哪个入口下','targets'],
    ['管理员','如何批量下达店铺目标？','targets'],
    ['管理员','店铺交接后个人销售业绩归谁？','shop-performance'],
    ['管理员','店铺归属怎么变更？','qy-store-owner'],
    ['运营','在哪里切换名下其他站点','shop-performance'],
    ['运营','库存和千易有差异怎么办','qy-stock-basis'],
    ['运营','为什么库存本次未返回','qy-stock-basis'],
    ['运营','ＴＫ 份额不足怎么办','qy-stock-basis'],
    ['管理员','寄样和线下出库怎么补关联','qy-outbound-link'],
    ['财务','归集申请编号未匹配有效原单','shop-collection'],
    ['财务','怎么把批发价格改成长期有效','id-price-review'],
    ['财务','同款不同颜色怎么统一报价','id-price-review'],
    ['销售','手机端看不到批发价格信息','id-price-guide'],
    ['销售','报价怎么带上商品主图导出给客户？','id-quote-export'],
    ['销售','客户退回办公室的货如何转给另一位客户','id-office-return'],
    ['销售','我的业绩怎么看？','id-sales-dashboard'],
    ['销售','Harga  perlu  diverifikasi','id-price-guide'],
    ['销售','Cara ekspor penawaran dengan foto?','id-quote-export'],
    ['销售','Bagaimana cara kirim barang retur di kantor ke pelanggan lain?','id-office-return'],
    ['销售','Di mana kinerja saya?','id-sales-dashboard'],
    ['管理员','国内订单从工厂直发怎么处理','domestic-factory-distribution'],
    ['运营','如何核对盘点记录','inventory-count'],
    ['运营','如何提交广告预算','advertising-budget'],
  ])assert.equal(match(role,question),id,question);
});

test('岗位指引不越过总部财务、海运专项授权和运营站点',async()=>{
  const list=a=>guidesFor(a).map(g=>g.id);
  const scoped=actor('财务',{financeMode:'scoped'});
  for(const a of [actor('海运'),actor('海运',{executionCapabilities:['advertising']}),actor('销售'),scoped]){
    assert.ok(!list(a).includes('shop-collection'));
    assert.equal((await answerEmployee(a,{question:'店铺归集',guideId:'shop-collection'})).guide,null);
  }
  const ship=actor('海运',{executionCapabilities:['withdrawals']});
  const collection=(await answerEmployee(ship,{question:'开时到账怎么导入'})).guide;
  assert.equal(collection.page,'execution-finance');
  assert.match(collection.steps.join(''),/下载预填模板.*已取消.*手续费.*匹配检查/);
  for(const a of [actor('运营',{site:'泰国'}),actor('工厂'),scoped]){
    assert.ok(!guidesFor(a).some(g=>g.page==='wholesale'));
  }
  for(const role of ['财务','供应链','销售','运营']){
    const ids=list(actor(role));
    assert.equal(ids.includes('id-quote-export'),['销售','运营'].includes(role));
    assert.equal(ids.includes('id-price-review'),role==='财务');
    assert.ok(!ids.some(id=>['targets','qy-store-owner','qy-outbound-link'].includes(id)));
  }
});

test('真实问答流程留在本地，能从入口继续追问并区分库存与核价',async t=>{
  const f=fixture();
  t.after(()=>f.sqlite.close());
  let upstream=0;
  const ask=(a,question,extra={})=>answerWithKnowledge(f.db,a,{question,...extra},
    {apiKey:'fixture-only',request:async()=>{upstream++;throw Error('unexpected remote request');}});
  const {sales,admin,indonesia}=f.users;
  assert.equal((await ask(indonesia,'店铺销售算在谁名下？')).guide?.id,'shop-performance');
  const price=await ask(sales,'手机端看不到批发价格信息');
  assert.equal(price.guide.view,'catalog');
  assert.match(price.guide.steps.join(''),/全部商品.*尚未发布.*其他颜色或尺码.*长期有效/);
  const turn=await ask(sales,'第二步呢',{previous:price.guide.id});
  assert.equal(turn.answer,price.guide.steps[1]);
  const quote=await ask(sales,'如何导出带图的客户报价？');
  assert.match(quote.guide.steps.join(''),/Excel.*JPG.*不含内部最低价/);
  const bahasa=await ask(sales,'Cara ekspor penawaran dengan foto?');
  assert.match(bahasa.guide.bahasaSummary,/Ekspor penawaran/);
  assert.equal(bahasa.guide.steps.length,3);
  assert.equal((await ask(sales,'下一步',{previous:bahasa.guide.id,previousStep:3})).intent,'handoff');
  const transfer=await ask(sales,'办公室退货怎么转给另一位客户？');
  assert.equal(transfer.guide.view,'orders');
  assert.match(transfer.guide.steps.join(''),/凭证号和行号.*仓外退货.*同一 SKU.*不扣仓库库存/);
  const unknown=await ask(indonesia,'库存本次未返回是什么意思？');
  assert.match(unknown.guide.steps.join(''),/不能按零.*历史值.*份额不足/);
  const target=await ask(admin,'销售目标从哪里下达？');
  assert.equal(target.guide.id,'targets');
  const owner=await ask(indonesia,'店铺交接后个人业绩归属怎么核对？');
  assert.match(owner.guide.steps.join(''),/实际发货日.*正目标/);
  assert.equal(upstream,0);
});
