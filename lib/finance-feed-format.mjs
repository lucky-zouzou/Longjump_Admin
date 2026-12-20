// Only these normalized fields cross the API. Amounts are decimal strings in major currency units.
export class FeedError extends Error {
  constructor(message, status=400){super(message);this.status=status}
}
export function feedKind(kind){
  if(!['bank','ksher','ads'].includes(kind))throw new FeedError('请选择流水来源');
  return kind;
}
export const minor = value=>Number(value.replace('.',''));
function money(input,label,allowZero=false){
  if(!/^(0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(input))throw new FeedError(label+'请填写原币数字，最多两位小数，不含千分位');
  const [whole,part='']=input.split('.');
  const value=whole+'.'+part.padEnd(2,'0');
  if(!allowZero&&!minor(value))throw new FeedError(label+'须大于零');
  return value;
}
export function normalizeFeed(kind,row,today=new Date(Date.now()+8*3600000).toISOString().slice(0,10)){
  feedKind(kind);
  if(!row||typeof row!=='object'||Array.isArray(row))throw new FeedError('流水格式无效');
  const read=(key,label,max=150,required=false)=>{
    const v=row[key]??'';
    if(typeof v!=='string'||v.length>max||Array.from(v).some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127)||required&&!v.trim())throw new FeedError('请填写有效的'+label);
    return v.trim();
  };
  const accountId=read('accountId','账户识别号',120,true),date=read('date','业务日期',10,true);
  const currency=read('currency','币种',3,true).toUpperCase();
  const shopId=read('shopId','千易店铺 ID',100,kind==='ads');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||date>today)throw new FeedError('业务日期须为有效的 YYYY-MM-DD，不能填未来日期');
  if(!(kind==='bank'?['IDR']:kind==='ads'?['IDR','PHP','VND','MYR','THB']:['CNY','IDR','PHP','VND','MYR','THB','USD']).includes(currency))throw new FeedError('流水币种与业务不符');
  const amount=money(read('amount','金额'),'金额',kind==='ads');
  if(kind==='ads'&&(!/^[a-zA-Z0-9_-]{1,100}$/.test(accountId)||!/^[a-zA-Z0-9_-]{1,100}$/.test(shopId)))throw new FeedError('请核对广告账户与千易店铺 ID');
  if(kind==='bank'&&minor(amount)%100)throw new FeedError('银行实收金额请使用整数印尼盾');
  const externalId=kind==='ads'?'SPAD:'+accountId+':'+date:read('externalId','入账流水号',150,true);
  const reference=read('reference','原单编号')||(kind==='ads'?externalId:'');
  const memo=read('memo','备注',300),evidence=read('evidence','凭据',500);
  const customerCode=read('customerCode','客户编号',80);
  const transaction=kind==='ksher'?(read('transaction','交易类型')||'collection'):kind;
  if(kind!=='ads'){
    const status=read('status','入账状态').toLowerCase(),direction=read('direction','收支方向').toLowerCase();
    if(status&&!['settled','completed','posted','已到账','已入账','完成','已完成','berhasil'].includes(status))throw new FeedError('仅可导入已到账或已结算流水');
    if(transaction==='bank'||transaction==='collection'){
      if(direction&&!['credit','cr','kredit','masuk','收入','入账','贷'].includes(direction))throw new FeedError('仅支持已到账收入，请剔除支出或待入账记录');
      const debit=read('debit','借方金额');
      if(debit&&minor(money(debit,'借方金额',true))>0)throw new FeedError('不能导入支出流水');
    }
  }
  let sourceAmount='',feeAmount='',destinationId='';
  if(kind==='ksher'){
    if(!['collection','conversion','transfer'].includes(transaction))throw new FeedError('请核对开时交易类型');
    feeAmount=money(read('feeAmount','手续费'),'手续费',true);
    const source=read('sourceAmount','交易原金额');
    if(source||transaction!=='collection'){
      sourceAmount=money(source,'交易原金额');
      if(transaction!=='conversion'&&minor(sourceAmount)!==minor(amount)+minor(feeAmount))throw new FeedError('原金额必须等于实收金额加手续费');
    }
    if(transaction==='conversion'&&currency==='CNY')throw new FeedError('换汇原币不能是人民币');
    if(transaction!=='transfer'&&read('destinationId','收款账户识别号')&&row.destinationId.trim()!==accountId)throw new FeedError('归集或换汇账户不一致，请核对原交易');
    if(transaction==='transfer'){
      if(currency!=='CNY')throw new FeedError('转款仅限人民币');
      destinationId=read('destinationId','人民币收款账户识别号',120,true);
    }
  }
  return {kind,accountId,date,currency,amount,externalId,reference,shopId,customerCode,feeAmount,evidence,memo,transaction,sourceAmount,destinationId};
}
const columns={
  bank:{accountId:'收款账户识别号',externalId:'银行流水号',date:'到账日期',currency:'币种',amount:'实收金额',direction:'收支方向',customerCode:'客户编号',reference:'订单编号',evidence:'凭据',memo:'备注',status:'入账状态',debit:'借方金额'},
  ksher:{accountId:'开时账户识别号',externalId:'开时交易流水号',date:'到账日期',currency:'原币币种',amount:'实收金额',feeAmount:'手续费',reference:'归集申请编号',sourceAmount:'交易原金额',evidence:'到账凭据',shopId:'店铺ID',memo:'备注',transaction:'交易类型',destinationId:'人民币收款账户识别号',direction:'收支方向',status:'入账状态',debit:'借方金额'},
  ads:{accountId:'广告账户ID',shopId:'店铺ID',date:'报表日期',currency:'币种',amount:'实际消耗',reference:'报表编号',evidence:'凭据',memo:'备注'}
};
const aliases={
  accountId:['account','rekening','account_ref','账号','账户识别号','store_id'],
  externalId:['流水号','transaction_id','no referensi','bank reference','reference no'],
  amount:['kredit','credit','入账金额','到账金额'],status:['状态','交易状态','transaction status'],debit:['debet','debit amount','借方','支出金额'],
  currency:['mata uang'],date:['tanggal','transaction date','日期'],memo:['keterangan','description','摘要'],
  reference:['订单号','order no'],customerCode:['customer code','kode pelanggan'],shopId:['千易店铺ID'],
  direction:['type','debit/credit','d/k','交易方向']
};
export function feedBook(XLSX,kind){
  const fields=columns[feedKind(kind)],sheet=XLSX.utils.aoa_to_sheet([Object.values(fields)]);
  sheet['!cols']=Object.keys(fields).map(()=>({wch:25}));
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,sheet,{bank:'银行收入',ads:'广告实际消耗',ksher:'开时交易'}[kind]);
  return book;
}
export function readFeedFile(XLSX,kind,buffer){
  const bytes=new Uint8Array(buffer);
  const binary=bytes[0]===0x50&&bytes[1]===0x4b||bytes[0]===0xd0&&bytes[1]===0xcf;
  const book=XLSX.read(binary?bytes:new TextDecoder('utf-8',{fatal:true}).decode(bytes),{type:binary?'array':'string',raw:true,cellNF:true,sheets:0});
  const sheet=book.Sheets[book.SheetNames[0]];
  if(!sheet?.['!ref'])throw new FeedError('请填写流水后再导入');
  const range=XLSX.utils.decode_range(sheet['!ref']);
  if(range.e.r-range.s.r>500||range.e.c-range.s.c>80)throw new FeedError('一次最多读取 500 行和 81 列');
  const cell=(r,c)=>sheet[XLSX.utils.encode_cell({r,c})],mapped=[];
  for(const [key,label] of Object.entries(columns[feedKind(kind)])){
    const extra=kind==='ads'?{amount:['expense','cpc_spend'],accountId:['store_id'],date:['日期'],shopId:['千易店铺id']}[key]||[]:
      (aliases[key]||[]).filter(name=>name!=='store_id');
    const legacy=kind==='ksher'?{externalId:'开时入账流水号',currency:'币种',amount:'开时实收金额',feeAmount:'原币手续费',sourceAmount:'本次归集金额'}[key]:null;
    const names=[key.toLowerCase(),label.toLowerCase(),...extra.map(name=>name.toLowerCase()),legacy];
    const indexes=[];
    for(let c=range.s.c;c<=range.e.c;c++)if(names.includes(String(cell(range.s.r,c)?.v??'').trim().toLowerCase()))indexes.push(c);
    if(indexes.length>1)throw new FeedError('重复列或含义不清，请核对'+label);
    if(indexes.length)mapped.push({key,c:indexes[0],label});
    else if(['accountId','date','currency','amount',kind==='ads'?'shopId':'externalId',kind==='ksher'?'feeAmount':''].includes(key))throw new FeedError('缺少列「'+label+'」，请按模板整理');
  }
  const rows=[];
  for(let r=range.s.r+1;r<=range.e.r;r++){
    const row={};
    for(const {key,c,label} of mapped){
      const x=cell(r,c);
      if(x?.f||x?.t==='e')throw new FeedError('第'+(r+1)+'行「'+label+'」需填写原始值，不能使用公式');
      let v=x?.v??'';
      if(x?.t==='n'){
        if(key==='date'&&XLSX.SSF.is_date(x.z))v=XLSX.SSF.format('yyyy-mm-dd',v,{date1904:!!book.Workbook?.WBProps?.date1904});
        if(['accountId','externalId','shopId','customerCode','reference','destinationId'].includes(key)){
          if(!Number.isSafeInteger(v)||v>=1e15||v<0)throw new FeedError('第'+(r+1)+'行请用文本格式保留完整编号');
          v=x.w??v;
        }
      }
      row[key]=String(v).trim();
    }
    if(!Object.values(row).some(Boolean))continue;
    const amountColumn=mapped.find(m=>m.key==='amount').c;
    const generic=String(cell(range.s.r,amountColumn)?.v??'').trim().toLowerCase()==='amount';
    if(generic&&!row.direction&&(kind==='bank'||kind==='ksher'&&(!row.transaction||row.transaction==='collection')))
      throw new FeedError('第'+(r+1)+'行使用通用金额列，请同时提供收支方向，或使用实收金额列');
    if(kind!=='ads'&&mapped.some(m=>m.key==='status')&&!row.status&&String(cell(range.s.r,mapped.find(m=>m.key==='status').c).v).trim()!=='入账状态')
      throw new FeedError('第'+(r+1)+'行请核对入账状态');
    rows.push({...row,fileRow:r+1});
  }
  if(!rows.length)throw new FeedError('文件中没有流水');
  return rows;
}
