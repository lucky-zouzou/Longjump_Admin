import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as X from 'xlsx';
import {readProfitSheet} from '../app/qprofit-file.ts';
import {createProfitNormalizer,createProfitReturnNormalizer,normalizeProfitRow,parseProfitSheet} from '../lib/qprofit-import.mjs';

const shops=[
 {id:'008',name:'SH&MALL-C',site:'印尼',channel:'Shopee',currency:'IDR'},
 {id:'009',name:'测试MY店',site:'马来西亚',channel:'TikTok',currency:'MYR'},
];
const headers=['ERP单号','平台单号','关联预先单号','是否预先单','平台','店铺','店铺站点','完成时间','原币种','订单收入','总成本','商品采购成本','头程成本','退款金额','退款数量','退货数量','其他收入/费用','系统SKU','仓库','店铺组','商品数量','收货人','联系电话','备注'];
const match=['S01','587597316774201100','S02','匹配单','SHOPEE','SH&MALL-C','ID','2026-12-31 23:59:59','IDR','Rp 101,321.00','0.0000','0','0','0','--','--','-4,185','SKU-01','测试仓','印尼一组','1','隐私姓名','电话','无关备注'];
const advance=['S02','587597316774201100','','预先单','SHOPEE','SH&MALL-C','ID','2026/12/5','IDR','0','-56253.4400','-52341.5950','-3911.845','--','--','--','0','SKU-01','测试仓','印尼一组',1];
const parse=(row,custom=shops)=>parseProfitSheet([headers,row],custom);
const update=(name,value,row=match)=>row.map((v,i)=>headers[i]===name?value:v);
const workbook=(matrix,extra=false,edit=()=>{},bookType='xlsx')=>{
 const book=X.utils.book_new(),sheet=X.utils.aoa_to_sheet(matrix);
 X.utils.book_append_sheet(book,X.utils.aoa_to_sheet([['说明']]),'导出说明');
 X.utils.book_append_sheet(book,sheet,'订单');
 if(extra)X.utils.book_append_sheet(book,X.utils.aoa_to_sheet(matrix),'另一张表');
 edit(sheet,book);
 return new File([X.write(book,{type:'array',bookType})],'运营毛利（新）.'+bookType);
};

test('运营毛利明细保留原币四位小数和有符号分项，按总成本取反且不重复计采购和头程',()=>{
 const matrix=[['运营毛利（新）'],headers,match,advance,[],['合计']];
 const {rows,errors}=parseProfitSheet(matrix,shops);
 assert.deepEqual(errors,[]);assert.equal(rows.length,2);
 const [m,a]=rows;
 assert.deepEqual([m.kind,m.erpNo,m.platformNos,m.refs,m.income,m.cost],['match','S01',['587597316774201100'],['S02'],101321,0]);
 assert.deepEqual([m.shopId,m.date,m.sku,m.group,m.warehouse,m.qty],['008','2026-12-31','SKU-01','印尼一组','测试仓',1]);
 assert.deepEqual([m.details['退款数量'],m.details['退款金额'],m.details['其他收入/费用']],[null,0,-4185]);
 assert.deepEqual([a.kind,a.date,a.cost,a.details['商品采购成本'],a.details['头程成本']],['advance','2026-12-05',56253.44,-52341.595,-3911.845]);
 assert.doesNotMatch(JSON.stringify(rows),/隐私|电话|备注/);
 assert.deepEqual(rows.map(createProfitNormalizer(shops)),rows);
});

test('正常单、多平台单号及冲回不丢失符号，退款不重复扣除',()=>{
 const h=['ERP 订单号','平台单号','预先单业务','千易店铺ID','订单收入','订单总成本','完成日期','销售平台','站点','佣金','退货数量','退款金额','交易手续费'];
 const row=['S03','2612296V543JBM\n00001234，1234455667788990033','否','009','(RM 45.46)','RM 26.15','2026-12-1','TikTok Shop','MY','- RM 8.25',1,'-40','--'];
 const {rows,errors}=parseProfitSheet([h,row],shops);assert.deepEqual(errors,[]);
 const [r]=rows;
 assert.deepEqual([r.kind,r.currency,r.income,r.cost,r.details['佣金'],r.details['退货数量'],r.details['退款金额']],['normal','MYR',-45.46,-26.15,-8.25,1,-40]);
 assert.deepEqual(r.platformNos,['00001234','1234455667788990033','2612296V543JBM']);
 assert.deepEqual(r.refs,[]);assert.equal(r.details['交易手续费'],null);
});

test('站点/平台/币种冲突、同名店、可能丢精度的单号和数据错误均阻止整批',()=>{
 for(const [name,bad,message] of [['平台','TikTok',/平台/],['店铺站点','MY',/站点/],['原币种','MYR',/币种/],['头程成本','-RM 1',/币种/],
  ['完成时间','2026-02-30',/完成时间/],['完成时间','2026-12-23 24:05',/完成时间/],['ERP单号','',/单号/],['平台单号',1234567890123456,/精度/],
  ['关联预先单号','5.2356E+10',/精度/],['订单收入','45,20',/格式/],['总成本','-23.12345',/格式/],['退货数量','3.4',/整数/],
  ['是否预先单','未知类型',/预先单业务/]]){
  const {rows,errors}=parseProfitSheet([headers,match,update(name,bad)],shops);
  assert.deepEqual(rows,[]);assert.match(errors[0],/第 3 行/);assert.match(errors[0],message);
 }
 const conflict=[...shops,{...shops[0],id:'010'}];
 assert.match(parse(match,conflict).errors[0],/唯一匹配/);
 assert.deepEqual(parseProfitSheet([[...headers,'店铺ID'],[...match,'008']],conflict).errors,[]);
 assert.match(parseProfitSheet([[...headers,'店铺ID'],[...match,'009']],shops).errors[0],/店铺名称/);
 assert.match(parseProfitSheet([[...headers,'完成日期'],match],shops).errors[0],/重复/);
 const missing=update('原币种','',update('订单收入','123'));
 assert.match(parse(missing).errors[0],/币种/);
});

test('服务端重验规范行，不信任未登记店铺、格式异常字段或请求附带隐私',()=>{
 const [m]=parse(match).rows;
 assert.deepEqual(normalizeProfitRow({...m,phone:'123456789'},shops),m);
 for(const bad of [{shopId:'unknown'},{kind:'unknown'},{details:{电话:123}},{income:'4.2'},{income:Infinity},{cost:0.00001},{qty:-1},{currency:'MYR'},{platformNos:'001'},{date:'2026-02-30'}])
  assert.throws(()=>normalizeProfitRow({...m,...bad},shops),{status:400});
 const [none]=parse(update('总成本','Rp --')).rows;assert.equal(none.cost,null);
 const [suffix]=parse(update('总成本','-52,341.595 IDR')).rows;assert.equal(suffix.cost,52341.595);
});

test('读取真实 XLSX 和 XLS 格式时处理 Excel 日期、文本单号、无关工作表及隐私列',async()=>{
 const excelSerial=Date.UTC(2026,11,31)/86400000+25569;
 for(const format of ['xlsx','xls']){
  const file=workbook([headers,update('完成时间',excelSerial+.8)],false,()=>{},format);
  const matrix=await readProfitSheet(file);
  assert.doesNotMatch(JSON.stringify(matrix),/电话|备注|隐私/);
  const {errors,rows}=parseProfitSheet(matrix,shops);assert.deepEqual(errors,[]);
  assert.equal(rows[0].date,'2026-12-31');assert.equal(rows[0].platformNos[0],match[1]);
 }
 const macFile=workbook([headers,update('完成时间',excelSerial-1462)],false,(_,b)=>{b.Workbook={WBProps:{date1904:true}};});
 assert.equal(parseProfitSheet(await readProfitSheet(macFile),shops).rows[0].date,'2026-12-31');
});

test('CSV 原始文本模式保留多单号、前导零、带千分位的金额和换行',async()=>{
 const csv='\uFEFFERP单号,平台单号,店铺ID,是否预先单,完成时间,订单收入,总成本,原币种\r\nS1,"00788\n587597316774201100",008,匹配单,2026-12-01,"10,121.42",0,IDR';
 const matrix=await readProfitSheet(new File([csv],'export.csv'));
 const {errors,rows}=parseProfitSheet(matrix,shops);assert.deepEqual(errors,[]);
 assert.equal(rows[0].income,10121.42);assert.deepEqual(rows[0].platformNos,['00788','587597316774201100']);
});

test('财务明细拒绝多表歧义、公式、精度损失和超限上传',async()=>{
 await assert.rejects(readProfitSheet(workbook([headers,match],true)),/多张/);
 await assert.rejects(readProfitSheet(workbook([headers,match],false,s=>{s.K2={t:'n',v:1,f:'1+0'};})),/公式/);
 await assert.rejects(readProfitSheet(workbook([headers,update('平台单号',1234567890123456)])),/精度/);
 await assert.rejects(readProfitSheet({name:'x.xlsx',size:40*1024*1024+1}),/40 MB/);
 await assert.rejects(readProfitSheet(new File(['a'],'x.docx')),/XLSX/);
});

const nativeHeader=['系统单号','线上单号','单据类型','系统单状态','完成时间','是否取消单','是否样品单','是否预先单',
 '回款状态','平台','店铺','店铺站点','系统SKU','SKU数量','币种','订单收入','总成本','测评费用','仓库操作费','毛利润','参考号'];
const nativeRow=(overrides={})=>{
 const base=['M01','26120112345E67','普通订单','已完成','2026-12-01 00:01:00 UTC+8','N','-','匹配单',
  '已回款','SHOPEE','SH&MALL-C','ID','SKU-01 * 2',2,'IDR',100,0,'--',0,100,'261130ABC'];
 return nativeHeader.map((key,i)=>Object.hasOwn(overrides,key)?overrides[key]:base[i]);
};
const parseNative=(...rows)=>parseProfitSheet([nativeHeader,...rows],shops);

test('千易原表 UTC+8 保留完成日，参考号与平台单号分开，隐藏明细仍参与校验',async()=>{
 const a=nativeRow({'系统单号':'A01','线上单号':'261130ABC','是否预先单':'预先单','回款状态':'-','订单收入':0,'总成本':-56.2534,
  '测评费用':-2,'仓库操作费':-4,'毛利润':-56.2534,'参考号':'26120112345E67'});
 const file=workbook([nativeHeader,nativeRow(),a],false,s=>{s['!rows']=[{}, {hidden:true}];});
 const {rows,errors,excluded}=parseProfitSheet(await readProfitSheet(file),shops);
 assert.deepEqual(errors,[]);assert.deepEqual(excluded,[]);
 const [m,c]=rows;
 assert.deepEqual([m.date,m.platformNos,m.reference,m.refs,m.sku,m.qty],['2026-12-01',['26120112345E67'],'261130ABC',[],'SKU-01',2]);
 assert.deepEqual([m.cancelled,m.sample,m.documentType,m.paymentStatus],[false,false,'普通订单','已回款']);
 assert.deepEqual([c.paymentStatus,c.reference,c.cost,c.details['毛利润'],c.details['评测费用'],c.details['仓库操作费']],['-','26120112345E67',56.2534,-56.2534,-2,-4]);
 assert.deepEqual(rows.map(createProfitNormalizer(shops)),rows);
});

test('SKU 数量按总件数复核，同一 SKU 合并，多 SKU 不摊分，退货参考号不参与配对',()=>{
 const single=nativeRow({'系统SKU':'SKU-01 * 1; SKU-01 * 1','是否取消单':'Y','回款状态':'未回款'});
 const multi=nativeRow({'系统单号':'O01','线上单号':'0025,0026','是否预先单':'-','系统SKU':'A * 1; B * 6; B * 1','SKU数量':8,'是否样品单':'Y'});
 const ret=nativeRow({'系统单号':'R01','单据类型':'退货单','是否预先单':'-','是否取消单':'-','订单收入':0,'总成本':34.5,'回款状态':'预估'});
 const {rows,errors}=parseNative(single,multi,ret);
 assert.deepEqual(errors,[]);
 const [a,b,c]=rows;
 assert.deepEqual([a.sku,a.qty,a.cancelled],['SKU-01',2,true]);
 assert.deepEqual([b.sku,b.qty,b.kind,b.sample,b.platformNos],['',8,'normal',true,['0025','0026']]);
 assert.deepEqual(b.skuItems,[{sku:'A',qty:1},{sku:'B',qty:7}]);
 assert.deepEqual([c.documentType,c.kind,c.cost,c.reference],['退货单','normal',-34.5,undefined]);
 assert.deepEqual(rows.map(createProfitNormalizer(shops)),rows);
 assert.match(parseNative(nativeRow({'SKU数量':1})).errors[0],/件数/);
 assert.match(parseNative(nativeRow({'系统SKU':'A * 1; B'})).errors[0],/SKU/);
});

test('仅明确未完成与 Lazada 排除，未完成退货只携带关联单号，完成行缺时间、日期矛盾与未知平台仍拦截',()=>{
 const wait=nativeRow({'系统单号':'R01','线上单号':'001,002','单据类型':'退货单','系统单状态':'待入库','完成时间':null,'是否预先单':'-'});
 const shipping=nativeRow({'系统单状态':'待发货','完成时间':'-'});
 const lazada=nativeRow({'平台':'LAZADA','店铺':'未接入店铺'});
 const {rows,errors,excluded}=parseNative(wait,nativeRow(),shipping,lazada);
 assert.deepEqual(errors,[]);assert.equal(rows.length,1);
 const signal={shopId:'008',erpNo:'R01',platformNos:['001','002']};
 assert.deepEqual(excluded,[{row:2,reason:'未完成且无完成时间',returnSignal:signal},{row:4,reason:'未完成且无完成时间'},{row:5,reason:'未接入 Lazada'}]);
 const normalize=createProfitReturnNormalizer(shops);
 assert.deepEqual(normalize({...signal,income:100,cost:100}),signal);
 for(const bad of [{shopId:'N/A'},{platformNos:[]},{erpNo:''},{platformNos:['1E+20']},{platformNos:[1234567890123456]}])
  assert.throws(()=>normalize({...signal,...bad}),{status:400});
 for(const bad of [{'完成时间':''},{'系统单状态':'待发货'},{'平台':'UNSUPPORTED'},{'完成时间':'2026-12-01 00:00:00 UTC+27'}]){
  const result=parseNative(wait,nativeRow(),nativeRow(bad));
  assert.deepEqual(result.rows,[]);assert.match(result.errors[0],/第 4 行/);
 }
});

test('丢失精度的参考号、取消与退货类型冲突、伪造多商品行均不能越过重验',()=>{
 const [m]=parseNative(nativeRow()).rows;
 for(const bad of [{reference:'5.235E+12'},{reference:1234567890123456},{reference:'1E21'},{kind:'normal'},{cancelled:'N'},{sample:1},
  {documentType:'退货单'},{paymentStatus:'未知'},{systemStatus:'待发货'},{skuItems:[]},{sku:'',skuItems:[{sku:'A',qty:1}]}])
  assert.throws(()=>normalizeProfitRow({...m,...bad},shops),{status:400});
 assert.throws(()=>normalizeProfitRow({...m,shopId:'009',currency:'MYR'},shops),/精度/);
 for(const bad of [{'参考号':'1E12'},{'参考号':'5.12345E+18'},{'是否取消单':'未知'},{'系统单状态':'未知'}])
  assert.match(parseNative(nativeRow(bad)).errors[0],/第 2 行/);
});
