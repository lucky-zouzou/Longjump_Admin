// Pass the lazy-loaded SheetJS module in, so viewing the finance page needs no spreadsheet bundle.
const columns=['withdrawalReference','accountRef','currency','bankReference','businessDate','sourceAmount','receivedAmount','feeAmount','evidence','accountVarianceReason'];
const names=['归集申请编号','开时账户识别号','币种','开时入账流水号','到账日期','本次归集金额','开时实收金额','原币手续费','到账凭据','账户差异原因'];

export function arrivalBook(XLSX,requests,accounts){
 if(!requests.length||requests.length>100)throw Error('每份模板需有 1 至 100 笔可报告原单');
 const refs=new Map(accounts.filter(a=>a.kind==='collection'&&a.active).map(a=>[a.id,a.account_ref]));
 const table=[[...names,'店铺（核对用）','剩余可报告（核对用）']];
 for(const r of requests){
  // Do not infer actual dates, amounts, fees or evidence from the withdrawal.
  table.push([r.reference,refs.get(r.data.destinationAccountId)||'',r.currency,'','','','','','','',
   r.data.shopName||r.data.shopId,(r.unreportedMinor/100).toFixed(2)]);
 }
 const sheet=XLSX.utils.aoa_to_sheet(table);
 sheet['!cols']=[32,23,10,28,17,20,20,16,32,32,34,26].map(wch=>({wch}));
 for(let i=1;i<table.length;i++)for(const c of ['A','B','D','E'])sheet[c+(i+1)].z='@';
 const book=XLSX.utils.book_new();
 XLSX.utils.book_append_sheet(book,sheet,'开时到账');
 return book;
}

export function readArrivalFile(XLSX,buffer){
 // Raw CSV prevents SheetJS from coercing reference 0001 into 1 or a long bank ID into a rounded number.
 const book=XLSX.read(buffer,{type:'array',raw:true,cellNF:true,sheets:0});
 const sheet=book.Sheets[book.SheetNames[0]];
 if(!sheet?.['!ref'])throw Error('文件为空，请填写到账流水');
 const range=XLSX.utils.decode_range(sheet['!ref']);
 if(range.e.r-range.s.r>100||range.e.c-range.s.c>100)throw Error('请使用导入模板，每次最多 100 行流水');
 const headers=XLSX.utils.sheet_to_json(sheet,{header:1,raw:false,defval:'',blankrows:true})[0].map(h=>String(h).trim());
 const cells=columns.map((key,i)=>{
  const matches=headers.flatMap((name,j)=>name===key||name===names[i]?[j+range.s.c]:[]);
  if(matches.length>1)throw Error(`模板列重复：${names[i]}`);
  if(!matches.length&&key!=='accountVarianceReason')throw Error(`缺少模板列：${names[i]}，请使用最新模板`);
  return matches[0];
 });
 const rows=[];
 for(let r=range.s.r+1;r<=range.e.r;r++){
  /** @type {Record<string,string>} */
  const row={};
  for(const [i,c] of cells.entries()){
   const cell=c==null?null:sheet[XLSX.utils.encode_cell({r,c})],key=columns[i];
   if(cell?.f||cell?.t==='e')throw Error(`第${r+1}行：${names[i]}请填写实际值`);
   let value=cell?.w??cell?.v??'';
   if(cell?.t==='n'){
    if(['withdrawalReference','accountRef','bankReference'].includes(key)&&(!Number.isSafeInteger(cell.v)||cell.v>=1e15))throw Error(`第${r+1}行：${names[i]}请按文本格式重新粘贴原编号`);
    if(['sourceAmount','receivedAmount','feeAmount'].includes(key))value=cell.v;
    if(key==='businessDate'&&XLSX.SSF.is_date(cell.z))value=XLSX.SSF.format('yyyy-mm-dd',cell.v,{date1904:!!book.Workbook?.WBProps?.date1904});
   }
   row[key]=String(value).trim();
  }
  rows.push(row);
 }
 while(rows.length&&!Object.values(rows.at(-1)).some(Boolean))rows.pop();
 if(!rows.length)throw Error('请填写 1 至 100 行流水');
 return rows;
}
