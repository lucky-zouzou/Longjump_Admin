import {PROFIT_ROW_LIMIT,profitColumn} from '../lib/qprofit-import.mjs';
import type {CellObject} from 'xlsx';

function csvText(bytes:ArrayBuffer){
 const b=new Uint8Array(bytes);
 if(b[0]===255&&b[1]===254)return new TextDecoder('utf-16le',{fatal:true}).decode(bytes);
 if(b[0]===254&&b[1]===255)return new TextDecoder('utf-16be',{fatal:true}).decode(bytes);
 try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
 catch{return new TextDecoder('gb18030',{fatal:true}).decode(bytes);}
}

export async function readProfitSheet(file:File):Promise<unknown[][]>{
 if(!/\.(xlsx|xls|csv)$/i.test(file.name))throw Error('请使用千易导出的 XLSX、XLS 或 CSV 文件');
 if(!file.size||file.size>40*1024*1024)throw Error('请上传不超过 40 MB 的非空文件，可按完成时间拆分');
 const [X,bytes]=await Promise.all([import('xlsx'),file.arrayBuffer()]);
 const csv=/\.csv$/i.test(file.name);
 const book=X.read(csv?csvText(bytes):bytes,{type:csv?'string':'array',raw:true,cellHTML:false,cellText:false,
  dense:true,cellFormula:true,cellNF:true,sheetRows:PROFIT_ROW_LIMIT+22});
 const candidates=book.SheetNames.flatMap(name=>{
  const sheet=book.Sheets[name],data=sheet?.['!data'];
  if(!data?.length)return [];
  const header=data.slice(0,20).findIndex(row=>row?.some(cell=>profitColumn(cell?.v)==='erpNo'));
  return header<0?[]:[{sheet,data,header}];
 });
 if(candidates.length!==1)throw Error(candidates.length?'存在多张订单明细表，请每次保留一张':'请导出含 ERP 单号的运营毛利订单明细表');
 const {sheet,data,header}=candidates[0];
 const range=X.utils.decode_range(sheet['!fullref']||sheet['!ref']||'A1');
 if(range.e.r>=PROFIT_ROW_LIMIT+22||range.e.c>=256||data.length>=PROFIT_ROW_LIMIT+22)throw Error('明细表过大，请清除多余空白，仅保留 50,000 行以内的订单和最多 256 列');
 // Project only known columns. Do not send the workbook, contact fields or free text to the API.
 const columns=data[header].flatMap((cell,col)=>{
  const key=profitColumn(cell?.v);
  return key?[{key,col}]:[];
 });
 const read=(cell:CellObject|undefined,key:string,row:number,col:number)=>{
  if(!cell)return null;
  const error=(why:string)=>Error('第 '+(row+1)+' 行 '+X.utils.encode_col(col)+' 列'+why);
  if(cell.f||cell.F||cell.t==='e'||(typeof cell.v==='string'&&/^\s*=/.test(cell.v)))throw error('存在公式或错误值，请保留原始数据');
  if(cell.t!=='n'||typeof cell.v!=='number')return cell.v??null;
  if(key==='date')return cell.v+(book.Workbook?.WBProps?.date1904?1462:0);
  const fmt=String(cell.z||'');
  if(X.SSF.is_date(fmt)||fmt.includes('%'))throw error('单元格格式不正确，请核对原始单号或金额');
  if(['erpNo','platformNos','refs','reference','shopId','sku'].includes(key)){
   if(!Number.isSafeInteger(cell.v)||cell.v<0||cell.v>=1e15)throw error('长单号可能已丢失精度，请从千易重新导出为文本');
   if(/^0{2,80}$/.test(fmt))return String(cell.v).padStart(fmt.length,'0');
  }
  return cell.v;
 };
 return data.map((row,r)=>r<header||!row?[]:columns.map(({key,col})=>read(row[col],key,r,col)));
}
