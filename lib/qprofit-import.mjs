// The QERP operating-profit export uses the completion day and signed amounts
// in each shop's original currency. This is separate from dispatch-day sales.
import {QIANYI_CHANNELS,QIANYI_SITES} from './qianyi-model.mjs';
import {SITE_MONEY} from './sales-money-quality.mjs';

export const PROFIT_ROW_LIMIT=50000;
const fail=message=>{throw Object.assign(new Error(message),{status:400});};
const aliases={
 shopId:['店铺ID','千易店铺ID','ERP店铺ID','系统店铺ID'],
 shop:['店铺','平台店铺','店铺名称','千易店铺','店铺名'],
 site:['店铺站点','站点','国家/站点'],channel:['平台','平台名称','销售平台'],
 erpNo:['ERP单号','ERP订单号','千易订单号','系统订单号','系统单号'],
 platformNos:['平台单号','平台订单号','线上单号','平台订单编号'],
 reference:['参考号'],documentType:['单据类型'],systemStatus:['系统单状态'],
 cancelled:['是否取消单'],sample:['是否样品单'],paymentStatus:['回款状态'],
 refs:['关联预先单号','预先单号','关联单号','关联ERP单号','预先单ERP单号','关联订单号','原ERP单号','原订单号','原平台单号','原单号','匹配单号','关联匹配单号'],
 date:['完成时间','订单完成时间','完成日期','订单完成日期','平台完成时间'],
 kind:['是否预先单','预先单业务','预先单类型','是否预先单业务','预先业务类型'],
 currency:['原币种','原币','币种','订单币种','交易币种','币种代码'],
 sku:['系统SKU','商品SKU','SKU','系统SKU编码','系统SKU编号','商品编码'],
 warehouse:['仓库','仓库名称','发货仓库','发货仓'],group:['店铺组','店铺组名称','店铺分组'],
 qty:['商品数量','商品总数量','销售数量','商品件数','数量','发货数量','SKU数量'],
 income:['订单收入','订单总收入'],cost:['总成本','订单总成本'],
};
const detailNames=[
 '交易手续费','佣金','达人/联盟佣金','达人佣金','联盟佣金','服务费','退货运费','退款金额','退款数量','退货数量',
 '其他收入/费用','买家实付金额','商品采购成本','采购货值成本','采购运费成本','头程成本','调拨费用',
 '尾程费用','评测费用','包材费用','仓储费用','广告费用','自定义费用','其他成本','其他费用','平台费用',
 '平台补贴','平台折扣','卖家折扣','商品金额','商品总金额','卖家优惠','优惠金额','运费','实际运费','运费补贴',
 '买家支付运费','卖家承担运费','税费','交易税','增值税','关税','总收入','总支出','平台收入','平台支出',
 '回款金额','预估回款金额','毛利','运营毛利','销售毛利',
 '商品优惠金额','商品优惠后金额','商家优惠','平台总支出','买家实付运费','卖家运费支出','仓库操作费','毛利润',
];
const detailSet=new Set(detailNames);
const byHeader=new Map();
const header=s=>String(s??'').normalize('NFKC').replace(/\s/g,'').replace(/\((?:原币种?|本币|元)\)$/,'').toUpperCase();
for(const [key,names] of Object.entries(aliases))for(const name of names)byHeader.set(header(name),key);
for(const name of detailNames)byHeader.set(header(name),name);
byHeader.set('测评费用','评测费用');
for(const [a,b] of Object.entries({'其它收入/费用':'其他收入/费用','其它收入费用':'其他收入/费用','其他收入费用':'其他收入/费用','达人联盟佣金':'达人/联盟佣金','达人/联盟分佣':'达人/联盟佣金','采购成本':'商品采购成本','退货件数':'退货数量','退款件数':'退款数量'}))byHeader.set(header(a),b);
export const profitColumn=value=>byHeader.get(header(value));
const empty=s=>/^(?:[-—–]+|N\/A|null)?$/i.test(s);
function clean(v,label,limit=160){
 if(v==null)return '';
 if(!['string','number'].includes(typeof v))fail(label+'格式错误');
 const s=String(v).trim();
 if(empty(s))return '';
 if(s.length>limit||/[\p{Cc}\p{Cf}]/u.test(s)||/^[=+@]/.test(s))fail(label+'格式异常，请使用原始文本数据');
 return s;
}
function identifier(v,label,channel){
 const id=clean(v,label);
 // A native 14-character Shopee text number starts with YYMMDD. Its
 // alphanumeric suffix may contain just one E between digits.
 const shopee=channel==='Shopee'&&typeof v==='string'&&id.length===14&&/^\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d*E\d+$/.test(id);
 if((typeof v==='number'&&(!Number.isSafeInteger(v)||v<0||v>=1e15))||(!shopee&&/^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i.test(id))||/^\d+\.\d+$/.test(id))fail(label+'可能已丢失精度，请从千易重新导出并保留文本格式');
 if(/[\s,;，；、]/.test(id))fail(label+'需要唯一单号');
 return id;
}
function identifiers(values,label,channel){
 if(!Array.isArray(values)||values.length>100)fail(label+'列表格式错误或超过 100 个');
 return [...new Set(values.map(v=>identifier(v,label,channel)).filter(Boolean))].sort();
}
function splitNos(v){
 if(v==null)return [];
 if(typeof v!=='string')return [v];
 if(v.length>16000)fail('单号列表过长');
 return v.trim().split(/[\s,;，；、]+/);
}
function completionDay(value){
 // Serial dates use Excel's 1900 system; the reader adjusts 1904 workbooks.
 if(typeof value==='number'&&value>=36526&&value<73051)return new Date((Math.floor(value)-25569)*86400000).toISOString().slice(0,10);
 const s=clean(value,'完成时间',40);
 // Preserve the day printed by QERP. Converting 00:xx UTC+8 through UTC shifts it to the previous day.
 const m=/^(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T](?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?: UTC\+0?8(?::00)?)?)?$/.exec(s);
 if(m){
  const d=[m[1],m[2].padStart(2,'0'),m[3].padStart(2,'0')].join('-');
  if(Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d)return d;
 }
 fail('请核对完成时间，需提供有效日期 YYYY-MM-DD');
}
const currencies=new Map(Object.entries({IDR:'IDR',RP:'IDR',印尼盾:'IDR',MYR:'MYR',RM:'MYR',马币:'MYR',令吉:'MYR',THB:'THB','฿':'THB',泰铢:'THB',PHP:'PHP','₱':'PHP',菲律宾比索:'PHP',VND:'VND','₫':'VND','Đ':'VND',越南盾:'VND',CNY:'CNY','¥':'CNY','￥':'CNY',人民币:'CNY',RMB:'CNY',USD:'USD','US$':'USD',美元:'USD'}));
function currencyOf(value){
 const s=clean(value,'币种',16).toUpperCase();
 if(!s)return '';
 const result=currencies.get(s);
 if(!result)fail('无法识别币种，请按原币种导出');
 return result;
}
const symbol=/^(US\$|[A-Z]{2,3}|[¥￥₫₱฿Đ]|印尼盾|马币|令吉|泰铢|菲律宾比索|越南盾|人民币|美元)/i;
const trailingSymbol=/\s*(US\$|[A-Z]{2,3}|[¥￥₫₱฿Đ]|印尼盾|马币|令吉|泰铢|菲律宾比索|越南盾|人民币|美元)$/i;
function decimal(v,label){
 if(v===null)return null;
 if(typeof v!=='number'||!Number.isFinite(v)||!Number.isSafeInteger(Math.round(v*1e4))||Math.round(v*1e4)/1e4!==v)fail(label+'须为有效数字，最多保留四位小数');
 return v===0?0:v;
}
function amount(v,label,unit){
 if(v==null||typeof v==='number')return decimal(v??null,label);
 if(typeof v!=='string'||v.length>72)fail(label+'格式错误');
 let s=v.trim().replace(/−/g,'-');
 if(empty(s))return null;
 const brackets=s.startsWith('(')&&s.endsWith(')');
 if(brackets)s=s.slice(1,-1).trim();
 let sign='';
 if(/^[+-]/.test(s)){sign=s[0];s=s.slice(1).trim();}
 const prefix=s.match(symbol);
 if(prefix){
  unit(currencyOf(prefix[0]));
  s=s.slice(prefix[0].length).trim();
  if(!sign&&!brackets&&empty(s)&&s)return null;
  if(!sign&&/^[+-]/.test(s)){sign=s[0];s=s.slice(1).trim();}
 }else{
  const suffix=s.match(trailingSymbol);
  if(suffix){unit(currencyOf(suffix[1]));s=s.slice(0,-suffix[0].length);}
 }
 if(brackets&&sign||!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,4}0*)?$/.test(s))fail(label+'格式错误，请核对千分位和小数位');
 return decimal((brackets||sign==='-'?-1:1)*Number(s.replaceAll(',','')),label);
}
function classify(value){
 const s=clean(value,'预先单业务').toUpperCase();
 if(['匹配单','匹配订单','预先匹配单','MATCH'].includes(s))return 'match';
 if(['预先单','预先订单','是','Y','ADVANCE'].includes(s))return 'advance';
 if(['','否','N','无','非预先单','普通单','普通订单','正常单','正常订单','NORMAL'].includes(s))return 'normal';
 fail('无法识别预先单业务，请核对匹配单、预先单或普通单');
}

function directory(shops){
 const ids=new Map(),names=new Map();
 for(const s of shops){
  const id=String(s.id).trim(),name=String(s.name).trim();
  ids.set(id,ids.has(id)?null:s);
  names.set(name,names.has(name)?null:s);
 }
 return {ids,names};
}
function resolveShop(r,{ids,names}){
 const id=identifier(r.shopId,'店铺 ID'),name=clean(r.shop,'店铺名称',240);
 const s=id?ids.get(id):name&&names.get(name);
 if(!s)fail('未唯一匹配千易店铺，请核对店铺 ID 或完整店名');
 if(!Object.values(QIANYI_CHANNELS).includes(s.channel)||!Object.values(QIANYI_SITES).includes(s.site))fail('店铺平台或站点超出当前接入范围');
 if(name&&name!==String(s.name).trim())fail('店铺名称与店铺 ID 不一致');
 const site=clean(r.site,'站点').toUpperCase(),channel=clean(r.channel,'平台').toUpperCase().replace(/\s*SHOP$/,'');
 if(site&&(QIANYI_SITES[site]||site)!==s.site)fail('站点与店铺不一致');
 if(channel&&(QIANYI_CHANNELS[channel]||channel)!==s.channel)fail('平台与店铺不一致');
 return s;
}
// The SKU数量 column is the combined number of pieces. A repeated SKU may
// appear more than once in W. No monetary amount is split between products.
function productFields(row){
 let sku=clean(row.sku,'系统 SKU',16000),items=row.skuItems;
 const qty=row.qty??null;
 if(qty!=null&&(!Number.isSafeInteger(qty)||qty<0))fail('商品数量须为非负整数');
 if(sku&&items!=null)fail('系统 SKU 与多商品明细重复');
 if(/[;；*]/.test(sku)){
  items=sku.split(/[;；]/).map(part=>{
   const m=/^([^*]+)\*\s*(\d+)$/.exec(part.trim());
   if(!m)fail('系统 SKU 明细应为 SKU * 数量');
   return {sku:m[1].trim(),qty:Number(m[2])};
  });
  sku='';
 }
 if(items==null)return {sku:clean(sku,'系统 SKU'),qty};
 if(!Array.isArray(items)||!items.length||items.length>100)fail('商品明细须为 1 至 100 行');
 const units=new Map();
 let total=0;
 for(const item of items){
  const code=clean(item?.sku,'系统 SKU');
  if(!code||/[;；*]/.test(code)||!Number.isSafeInteger(item.qty)||item.qty<1)fail('请核对系统 SKU 及件数');
  units.set(code,(units.get(code)||0)+item.qty);
  total+=item.qty;
 }
 if(!Number.isSafeInteger(total)||(qty!=null&&total!==qty))fail('SKU 明细件数与商品数量不一致');
 if(units.size===1)return {sku:units.keys().next().value,qty:total};
 return {sku:'',qty:total,skuItems:[...units].map(([sku,qty])=>({sku,qty}))};
}
function sourceFields(row,channel){
 const out={};
 if(row.reference!==undefined){
  if(row.kind==='normal')fail('普通单不能指定预先单参考号');
  out.reference=identifier(row.reference,'参考号',channel);
 }
 for(const k of ['cancelled','sample'])if(row[k]!==undefined){
  if(typeof row[k]!=='boolean')fail('取消与样品标记须为布尔值');
  out[k]=row[k];
 }
 if(row.documentType!==undefined){
  if(!['普通订单','退货单'].includes(row.documentType))fail('单据类型无效');
  if(row.documentType==='退货单'&&row.kind!=='normal')fail('退货单不可作为匹配单或预先单');
  out.documentType=row.documentType;
 }
 if(row.paymentStatus!==undefined){
  if(!['已回款','未回款','预估','-'].includes(row.paymentStatus))fail('回款状态无效');
  out.paymentStatus=row.paymentStatus;
 }
 if(row.systemStatus!==undefined&&row.systemStatus!=='已完成')fail('请核对系统单状态与完成时间');
 return out;
}
function normalize(row,index){
 if(!row||typeof row!=='object'||!row.shopId)fail('缺少千易店铺 ID');
 const shop=resolveShop(row,index),currency=currencyOf(row.currency);
 if(!currency||currency!==(shop.currency||SITE_MONEY[shop.site]))fail('币种缺失或与千易店铺不一致，请按原币种导出');
 const erpNo=identifier(row.erpNo,'ERP 单号');
 if(!erpNo||/^(?:0+|无|未知)$/.test(erpNo))fail('缺少有效 ERP 单号');
 if(!['match','advance','normal'].includes(row.kind))fail('预先单业务无效');
 const details={};
 if(row.details!=null&&(typeof row.details!=='object'||Array.isArray(row.details)))fail('费用明细格式错误');
 for(const [k,v] of Object.entries(row.details||{})){
  if(!detailSet.has(k))fail('包含非报表费用字段');
  details[k]=decimal(v,k);
  if((k==='退款数量'||k==='退货数量')&&v!=null&&!Number.isInteger(v))fail(k+'须为整数');
 }
 const income=decimal(row.income,'订单收入'),cost=decimal(row.cost,'总成本');
 if(income===null&&cost===null&&!Object.values(details).some(v=>v!=null))fail('缺少收入、成本和明细');
 const {sku,...products}=productFields(row);
 return {shopId:String(shop.id),erpNo,platformNos:identifiers(row.platformNos??[],'平台单号',shop.channel),refs:identifiers(row.refs??[],'关联单号',shop.channel),
  sku,kind:row.kind,date:completionDay(row.date),currency,income,cost,details,
  group:clean(row.group,'店铺组'),warehouse:clean(row.warehouse,'仓库'),...products,...sourceFields(row,shop.channel)};
}
export function createProfitNormalizer(shops){const index=directory(shops);return row=>normalize(row,index);}
export function normalizeProfitRow(row,shops){return createProfitNormalizer(shops)(row);}

function flag(value,label){
 const s=String(value??'').trim().toUpperCase();
 if(['N','否','-','0'].includes(s))return false;
 if(['Y','是','1'].includes(s))return true;
 fail('请核对'+label+'标记');
}
const incomplete=new Set(['待发货','待审核','待入库','待买家退回','收货中']);
// A return in progress can block automatic cost attribution even though
// it cannot yet contribute income, expenses or a completion date.
function returnSignal(row,index){
 if(!row||!row.shopId)fail('退货单缺少店铺 ID');
 const shop=resolveShop(row,index),erpNo=identifier(row.erpNo,'退货单号');
 const platformNos=identifiers(row.platformNos,'退货线上单号',shop.channel);
 if(!erpNo||/^(?:0+|无|未知)$/.test(erpNo)||!platformNos.length||platformNos.some(n=>/^(?:0+|无|未知)$/.test(n)))fail('退货单号或线上单号无效');
 return {shopId:String(shop.id),platformNos,erpNo};
}
export function createProfitReturnNormalizer(shops){
 const index=directory(shops);
 return row=>returnSignal(row,index);
}
function exclusion(cells,fields,index,row){
 const get=k=>cells[fields.get(k)];
 const platform=clean(cells[fields.get('channel')],'平台').toUpperCase();
 if(platform==='LAZADA')return {row,reason:'未接入 Lazada'};
 const status=clean(cells[fields.get('systemStatus')],'系统单状态');
 if(!incomplete.has(status)||!empty(String(get('date')??'').trim()))return null;
 const out={row,reason:'未完成且无完成时间'};
 if(String(get('documentType')??'').trim()==='退货单'&&get('erpNo')&&get('platformNos')){
  const shop=resolveShop({shopId:get('shopId'),shop:get('shop'),site:get('site'),channel:platform},index);
  out.returnSignal=returnSignal({shopId:shop.id,erpNo:get('erpNo'),platformNos:splitNos(get('platformNos'))},index);
 }
 return out;
}
function parseRow(cells,fields,index){
 const get=k=>cells[fields.get(k)],shopId=get('shopId'),shop=get('shop');
 const s=resolveShop({shopId,shop,site:get('site'),channel:get('channel')},index);
 let currency=currencyOf(get('currency'));
 const unit=c=>{if(currency&&c!==currency)fail('同一行含不同币种，请按原币种导出');currency=c;};
 const income=amount(get('income'),'订单收入',unit),signedCost=amount(get('cost'),'总成本',unit);
 const details={};
 for(const [key,col] of fields)if(detailSet.has(key))details[key]=amount(cells[col],key,unit);
 const kind=classify(get('kind')),source={};
 // In QERP, BH on a return can refer to its original order. It is not
 // evidence for matching advance costs and must not enter the pairing index.
 if(kind!=='normal'&&fields.has('reference'))source.reference=get('reference')??'';
 if(fields.has('cancelled'))source.cancelled=flag(get('cancelled'),'取消单');
 if(fields.has('sample'))source.sample=flag(get('sample'),'样品单');
 for(const key of ['systemStatus','documentType','paymentStatus'])if(fields.has(key))source[key]=String(get(key)??'').trim();
 // QERP's total already includes the breakdown. Negate exactly once so
 // ordinary expense is positive, but a reversal is a negative expense.
 return normalize({shopId:String(s.id),erpNo:get('erpNo'),platformNos:splitNos(get('platformNos')),refs:fields.get('refs').flatMap(col=>splitNos(cells[col])),
  sku:get('sku'),kind,...source,date:get('date'),currency,income,cost:signedCost===null?null:-signedCost,
  details,group:get('group'),warehouse:get('warehouse'),qty:amount(get('qty'),'商品数量',()=>fail('商品数量请填写整数'))},index);
}
export function parseProfitSheet(matrix,shops){
 const rows=[],errors=[],excluded=[];
 try{
  if(!Array.isArray(matrix))fail('请使用千易运营毛利订单明细表');
  const line=matrix.slice(0,20).findIndex(row=>Array.isArray(row)&&row.some(h=>profitColumn(h)==='erpNo'));
  if(line<0)fail('未找到 ERP 单号，请导出千易运营毛利的订单明细');
  const fields=new Map([['refs',[]]]);
  matrix[line].forEach((h,col)=>{
   const key=profitColumn(h);
   if(!key)return;
   if(key==='refs'){fields.get('refs').push(col);return;}
   if(fields.has(key))fail('表头重复，请核对'+(aliases[key]?.[0]||key));
   fields.set(key,col);
  });
  for(const key of ['kind','date','income','cost'])if(!fields.has(key))fail('缺少'+aliases[key][0]+'列，请按完成时间导出运营毛利订单明细');
  if(!fields.has('shopId')&&!fields.has('shop'))fail('请保留店铺 ID 或店铺名称');
  const index=directory(shops);
  let n=0,failed=0;
  for(let i=line+1;i<matrix.length;i++){
   const cells=matrix[i];
   if(!cells||Array.isArray(cells)&&!cells.some(c=>c!=null&&String(c).trim()))continue;
   if(!Array.isArray(cells))fail('第 '+(i+1)+' 行格式错误');
   if(/^(合计|总计)$/.test(String(cells[fields.get('erpNo')]||cells.find(c=>String(c??'').trim())).trim())&&!cells[fields.get('date')])continue;
   if(++n>PROFIT_ROW_LIMIT)fail('每次最多导入 50,000 条订单，请按完成时间拆分文件');
   try{
    const skip=exclusion(cells,fields,index,i+1);
    if(skip)excluded.push(skip);
    else rows.push(parseRow(cells,fields,index));
   }
   catch(e){if(++failed<=20)errors.push('第 '+(i+1)+' 行：'+e.message);}
  }
  if(failed>20)errors.push('另有 '+(failed-20)+' 行错误，请一并核对原表');
  if(!n)fail('未读取到订单明细');
 }catch(e){errors.push(e.message);}
 return {rows:errors.length?[]:rows,errors,excluded};
}
