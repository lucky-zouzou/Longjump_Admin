const labels={shopId:'店铺ID',from:'开始日期',to:'结束日期',currency:'币种',amount:'广告实际消耗',reference:'报表编号',evidence:'凭证依据'};
const currencies=['CNY','USD','IDR','MYR','PHP','THB','VND'];
const directory='店铺清单';
const validDate=d=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const periodError='请选择同月且已结束的完整日期范围（北京时间）';

export function adsImportBook(X,{shops,from,to}){
 const book=X.utils.book_new();
 const sheet=X.utils.aoa_to_sheet([Object.values(labels)]);
 sheet['!cols']=[22,16,16,12,20,36,56].map(wch=>({wch}));
 X.utils.book_append_sheet(book,sheet,'广告消耗');
 const list=X.utils.aoa_to_sheet([['店铺ID','店铺名称','站点','店铺币种','所选开始日期','所选结束日期'],
  ...shops.map(s=>[String(s.id),s.name,s.site,s.currency,from,to])]);
 list['!cols']=[22,48,15,15,19,19].map(wch=>({wch}));
 list['!autofilter']={ref:list['!ref']};
 X.utils.book_append_sheet(book,list,directory);
 return book;
}

function cellValue(X,cell,key,line,date1904){
 if(!cell)return '';
 const where='第 '+line+' 行「'+labels[key]+'」';
 if(cell.f||cell.F||cell.t==='e'||cell.t==='b'||/^\s*=/.test(cell.v))throw Error(where+'请粘贴实际值，不能使用公式、错误或布尔值');
 if(cell.t==='n'){
  if(key==='from'||key==='to'){
   const d=Number.isInteger(cell.v)&&X.SSF.parse_date_code(cell.v,{date1904});
   if(!d)throw Error(where+'请填写不含时间的日期');
   return [d.y,d.m,d.d].map(n=>String(n).padStart(2,'0')).join('-');
  }
  if(key==='shopId'||key==='reference'){
   if(!Number.isSafeInteger(cell.v)||cell.v>=1e15||cell.v<0)throw Error(where+'请按文本格式重新粘贴原编号，以免损失精度');
   if(/^\d+$/.test(cell.w))return cell.w;
  }
  if(key==='amount'&&(/%/.test(cell.w)||X.SSF.is_date(cell.z||'')))throw Error(where+'请填写原币金额');
 }
 return String(cell.v??'').trim();
}

// Keep CSV identifiers as text and monetary values unrounded, even when Excel displays fewer decimals.
export function readAdsImport(X,name,buffer){
 if(!/\.(csv|xlsx)$/i.test(name))throw Error('请选择 CSV 或 XLSX 文件');
 if(buffer.byteLength>10*1024*1024)throw Error('文件不能超过 10 MB，请拆分后导入');
 const csv=/\.csv$/i.test(name);
 let input=buffer;
 if(csv){
  try{input=new TextDecoder('utf-8',{fatal:true}).decode(buffer);}
  catch{input=new TextDecoder('gb18030',{fatal:true}).decode(buffer);}
 }
 const book=X.read(input,{type:csv?'string':'array',raw:true,cellFormula:true,cellNF:true,sheetRows:5002});
 const names=book.SheetNames.filter(n=>n!==directory);
 if(names.length!==1)throw Error('请仅保留一张广告数据表和可选的店铺清单');
 const sheet=book.Sheets[names[0]];
 if(!sheet?.['!ref'])throw Error('广告数据表为空');
 const range=X.utils.decode_range(sheet['!fullref']||sheet['!ref']);
 if(range.e.r>5000||range.e.c>100)throw Error('请使用模板并清除多余空行或列，每次最多 50 行广告消耗');
 const columns=new Map(),lines=new Set(),dataColumns=new Map();
 for(const address of Object.keys(sheet)){
  if(address.startsWith('!'))continue;
  const {r,c}=X.utils.decode_cell(address),cell=sheet[address];
  if(!cell.f&&!cell.F&&cell.t!=='e'&&!String(cell.v??'').trim())continue;
  if(r){lines.add(r);if(!dataColumns.has(c))dataColumns.set(c,address);continue;}
  const title=String(cell.v).replace(/\s/g,'');
  const key=Object.keys(labels).find(k=>labels[k]===title||k===title);
  if(!key||cell.f||cell.t==='e')throw Error('表头 '+address+' 无法识别，请按模板填写');
  if(columns.has(key))throw Error('模板列重复「'+labels[key]+'」');
  columns.set(key,c);
 }
 for(const key of Object.keys(labels))if(!columns.has(key))throw Error('缺少模板列「'+labels[key]+'」');
 if(!lines.size)throw Error('请在广告消耗表填写至少一行数据');
 if(lines.size>50)throw Error('每次最多 50 行广告消耗，请拆分后导入');
 const used=new Set(columns.values());
 for(const [c,address] of dataColumns)if(!used.has(c))throw Error('单元格 '+address+' 缺少对应表头，请按模板填写');
 return [...lines].sort((a,b)=>a-b).map(r=>{
  const value=key=>cellValue(X,sheet[X.utils.encode_cell({r,c:columns.get(key)})],key,r+1,!!book.Workbook?.WBProps?.date1904);
  return {line:r+1,item:{shopId:value('shopId'),from:value('from'),to:value('to'),currency:value('currency').toUpperCase(),
   amount:value('amount'),reference:value('reference'),evidence:value('evidence')}};
 });
}

export function previewAdsImport(entries,{shops,rows,from,to},now=Date.now()){
 const today=new Date(now+8*3600000).toISOString().slice(0,10);
 const periodOk=validDate(from)&&validDate(to)&&from<=to&&to<today&&from.slice(0,7)===to.slice(0,7);
 const active=rows.filter(r=>r.category==='ads'&&r.status!=='void');
 return entries.map(({line,item})=>{
  const matches=shops.filter(s=>s.id===item.shopId);
  const shop=matches.length===1?matches[0]:null;
  const errors=[];
  if(!item.shopId||item.shopId.length>240||!shop)errors.push('请按店铺清单填写唯一店铺ID');
  const dated=validDate(item.from)&&validDate(item.to)&&item.from<=item.to;
  if(!periodOk)errors.push(periodError);
  else if(!dated||item.from<from||item.to>to)errors.push('请填写所选范围内的起止日期 YYYY-MM-DD');
  if(!currencies.includes(item.currency))errors.push('币种须为 '+currencies.join(' / '));
  if(!/^\d+(\.\d{1,2})?$/.test(item.amount)||Number(item.amount)>1e9)errors.push('金额须为 0 至 10 亿的数字，最多两位小数，无消耗请明确填 0');
  if(!item.reference||item.reference.length>240)errors.push('报表编号必填且最多 240 字');
  if(!item.evidence||item.evidence.length>1000)errors.push('凭证依据必填且最多 1000 字');
  if(shop){
   const same=active.filter(r=>r.shop_id===item.shopId);
   const other=entries.filter(e=>e.line!==line&&e.item.shopId===item.shopId);
   const duplicate=other.find(e=>e.item.reference===item.reference);
   const overlap=other.find(e=>e.item.from<=item.to&&e.item.to>=item.from);
   if(item.reference&&duplicate)errors.push('与第 '+duplicate.line+' 行同店报表编号重复');
   if(dated&&overlap)errors.push('与第 '+overlap.line+' 行同店日期重叠');
   if(item.reference&&same.some(r=>r.source_reference===item.reference))errors.push('该店已登记此报表编号');
   const conflict=same.find(r=>r.from_date<=item.to&&r.to_date>=item.from);
   if(dated&&conflict)errors.push('与已登记期间重叠（'+conflict.from_date+' 至 '+conflict.to_date+'）');
  }
  return {line,item,shop,errors,crossCurrency:!!shop?.currency&&currencies.includes(item.currency)&&shop.currency!==item.currency};
 });
}
