import {costTicketSchema} from './cost-import-schema.mjs';
import {returnProofLine,invalidProofLine} from './wholesale-return-proof.mjs';
import {salesMoney,salesFinancials} from './sales-data.mjs';
// Shared by the spreadsheet preview and the server. Quantities are never rounded.
export const IMPORT_MAX_ROWS=200;
export const IMPORT_MAX_BYTES=10*1024*1024;
const col=(key,label,aliases=[],required=true,type='text',max=240)=>({key,label,aliases:[key,label,...aliases],required,type,max});
const sku=col('sku','SKU',['商品编码','货号','商品编号','款号','Seller SKU','SKU ID','SKU Induk'],true,'sku',120);
const name=col('name','商品名称',['品名','Product name','Nama produk'],false,'text',120);
const qty=col('qty','数量',['销量','销售量','件数','实收数量','Quantity','Units','Units confirmed','Jumlah'],true,'positive');
const site=col('site','站点',['国家','Site']);
const channel=col('channel','渠道',['平台','Channel']);
const itemId=col('itemId','明细编号',['明细ID','Item ID','ID rincian'],false,'text',120);
export const IMPORT_SCHEMAS={
  transport:{title:"海运发货明细",maxRows:1000,columns:[col("orderRef","采购订单号",["系统订单号"],false,"text",100),sku,site,channel,col("warehouseName","目的仓",["仓库名称"],false,"text",120),qty,col("packingNo","装箱单号",[],false,"text",100)]},
  factoryStock:{title:'工厂成品库存',maxRows:1000,columns:[sku,col('batchNo','工厂批次',[],true,'text',100),col('qty','数量',[],true,'nonnegative'),col('owner','货权',[],true),col('businessDate','盘点或入库日期',[],true,'date'),col('cartonQty','每箱件数',[],false,'positive'),col('sourceRef','来源单据',[],true,'text',240),col('evidence','核对依据',[],true,'reason',1000)]},
  costTicket:costTicketSchema,
  dispatchNotice:{title:'发货通知',maxRows:1000,columns:[
    col('noticeNo','通知单号',['发货通知单号'],true,'text',100),col('orderRef','采购订单号',['系统订单号','采购单号','Order number'],true,'text',100),
    site,channel,col('warehouseName','目的仓',['目的仓名称','仓库名称'],true,'text',120),col('shippingDate','计划发货日',['计划发货日期'],true,'date'),
    col('receiver','收货联系人',['收货人'],true,'text',120),col('phone','收货电话',['联系电话'],true,'text',80),col('address','实际收货地址',['收货地址'],true,'text',600),
    sku,col('qty','通知数量',['本次通知数量','发货数量','数量'],true,'positive'),col('cartonSpec','箱规',[],false,'text',100),col('cartons','计划箱数',['箱数'],false,'positive'),
    col('qrCode','SKU二维码或标识',['二维码','SKU二维码 / 标识'],false,'text',200),col('remark','明细备注',['备注'],false),
    col('reallocationText','调出来源',['调拨来源'],false,'text',600),col('demandBasis','发货数量依据',['需求依据'],true,'reason',1500),col('instructions','发货要求',['包装要求'],false,'text',2000)
  ]},
  marketingSample:{title:'寄样申请明细',maxRows:100,columns:[sku,name,col('qty','寄样数量',['数量','样品数量','sampleQty','Sample quantity','Quantity','Jumlah sampel','Jumlah'],true,'positive')]},
  domesticOrder:{title:'国内订单商品明细',maxRows:300,columns:[sku,name,qty,col('unitPrice','人民币单价',['单价','成交单价','单价CNY','Unit price CNY','Harga CNY'],true,'money')]},
  sales:{title:'销售数据',columns:[sku,name,{...qty,type:'nonnegative'},col('unitPrice','成交单价',['单价','销售价格','Unit price','Sale price','Harga satuan'],false,'money'),col('amount','销售额',['成交金额','实付金额','Sales amount','Revenue','GMV','Total revenue'],false,'money'),col('adCost','投放成本',['广告费','广告成本','广告消耗','Ad spend','Ad cost','Advertising cost','Spend','Biaya iklan'],false,'money'),col('currency','币种',['Currency','Mata uang'],false)],maxRows:5000},
  monthlyPlan:{title:'月度备货计划',maxRows:1000,columns:[sku,name,col('qty','备货数量',['数量','提交数量','计划数量','需求数量','Quantity','Jumlah'],true,'positive'),col('reason','调整原因',['原因','备货原因','备注','Reason'],false,'text',240)]},
  inventory:{title:'库存盘点',columns:[site,channel,sku,name,col('countedQty','盘点实数',['库存','库存数量','实盘数量','期初库存'],true,'nonnegative'),col('reason','调整原因',['原因'],true,'reason')]},
  inbound:{title:'到仓商品明细',columns:[col('receiptNo','到仓单号',['入库单号'],true,'text',80),col('businessDate','实际到仓日期',['到仓日期'],true,'date'),sku,name,site,channel,col('warehouseCode','目的仓编码',['仓库编码'],false,'text',80),qty,col('stockState','入库状态',['库存状态'],false),col('sourceBatch','关联历史生产批次',['生产批次','批次ID'],false,'text',80),col('proofRef','到仓凭证',['凭证','文件编号'],true,'text',240),col('note','入库说明',['例外原因','说明'],true,'reason')]},
  order:{title:'批发订单明细',columns:[sku,qty,col('unitPrice','成交单价IDR',['成交单价','单价','Unit price','Harga satuan','Harga satuan IDR','Harga satuan transaksi IDR'],true,'positive'),col('productColor','产品颜色',['颜色','Warna produk'],false,'text',80),col('productSize','产品尺寸',['尺寸','Ukuran produk'],false,'text',80)]},
  shipment:{title:'发货明细',columns:[itemId,sku,qty]},
  receipt:{title:'到仓实收明细',columns:[itemId,sku,qty,col('quarantineQty','隔离数量',['破损数量'],false,'nonnegative')]},
  returns:{title:'退货验收单',maxRows:1,columns:[sku,qty,col('businessDate','收回日期',['日期','Tanggal penerimaan retur'],true,'date'),col('proofRef','验收单号',['凭证','凭证号','Nomor bukti penerimaan'],true,'text',240),col('reason','退货原因',['原因','Alasan retur'],true,'reason'),col('proofLine','凭证行号',['验收单行号','Nomor baris bukti'],false,'proofLine'),itemId]},
};
const headerKey=value=>String(value??'').replace(/^\uFEFF/,'').trim().toLowerCase().replace(/[\s_（）()]/g,'');
const blank=value=>value===undefined||value===null||String(value).trim()==='';
function integer(value,label,min,max=1_000_000_000){
  if(blank(value)||typeof value==='boolean'||typeof value==='object')throw Error(`${label}必须是${min?'正':'非负'}整数`);
  const text=String(value).trim();
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text))throw Error(`${label}必须是整数，不能包含小数、负数或其他文字`);
  const n=Number(text.replaceAll(',',''));
  if(!Number.isSafeInteger(n)||n<min||n>max)throw Error(`${label}须在${min}—${max.toLocaleString('en-US')}之间`);
  return n;
}
export function validateImportRows(kind,input,defaults={},limits={}){
  const schema=IMPORT_SCHEMAS[kind];
  if(!schema)throw Error('不支持的导入类型');
  if(!Array.isArray(input)||!input.length)throw Error('文件中没有可导入的数据');
  const maxRows=limits.maxRows??schema.maxRows??IMPORT_MAX_ROWS;
  if(!Number.isSafeInteger(maxRows)||maxRows<0)throw Error("导入行数上限无效");
  if(input.length>maxRows)throw Error(`每次最多导入${maxRows}行，请拆分文件`);
  const errors=[],rows=[],seen=new Set();
  input.forEach((raw,index)=>{
    const rowNumber=Number.isSafeInteger(raw?._row)&&raw._row>=2?raw._row:index+2;
    try{
      if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('明细格式无效');
      const row={_row:rowNumber};
      for(const c of schema.columns){
        const value=blank(raw[c.key])?defaults[c.key]??'':raw[c.key];
        if(c.type==='proofLine'){
          row[c.key]=returnProofLine(value);
          if(!row[c.key])throw Error(invalidProofLine);
          continue;
        }
        if(blank(value)){if(c.required)throw Error(`缺少${c.label}`);row[c.key]=c.type==='nonnegative'?0:'';continue;}
        if(c.type==='money'){row[c.key]=salesMoney(value,c.label);continue;}
        if(c.type==='positive'||c.type==='nonnegative'){row[c.key]=integer(value,c.label,c.type==='positive'?1:0,kind==='marketingSample'?10000:1_000_000_000);continue;}
        if(!['string','number'].includes(typeof value))throw Error(`${c.label}格式无效`);
        const text=String(value).trim();
        if(text.length>c.max)throw Error(`${c.label}超过${c.max}个字符`);
        if(c.type==='reason'&&text.length<4)throw Error(`${c.label}至少填写4个字符`);
        if(c.type==='date'&&(!/^\d{4}-\d{2}-\d{2}$/.test(text)||!Number.isFinite(Date.parse(text))||new Date(text).toISOString().slice(0,10)!==text))throw Error(`${c.label}须为有效日期 YYYY-MM-DD`);
        row[c.key]=c.type==='sku'?text.toUpperCase():text;
      }
      if(row.site&&!['马来西亚','印尼','泰国','越南','菲律宾'].includes(row.site))throw Error('站点必须为马来西亚、印尼、泰国、越南或菲律宾');
      if(row.channel&&!['TikTok','Shopee','线下分销'].includes(row.channel))throw Error('渠道必须为 TikTok、Shopee 或线下分销');
      if(kind==='inbound'){
        row.stockState=({'可售':'available','隔离':'quarantine','待上架':'pending'})[row.stockState]||row.stockState||(row.sourceBatch?'pending':'available');
        if(!['available','quarantine','pending'].includes(row.stockState))throw Error('入库状态须为可售、隔离或待上架');
        if(row.sourceBatch&&row.stockState!=='pending')throw Error('关联历史生产批次须先入待上架库存');
        if(!row.sourceBatch&&row.stockState==='pending')throw Error('无关联批次的货物，验收合格选择可售，未验收或破损选择隔离');
        if(/^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(row.proofRef))throw Error('到仓凭证不能只填日期，请填写签收单号或文件编号');
      }
      if(kind==='sales')salesFinancials(row,defaults.currency||'');
      if(kind==='domesticOrder'&&Number(row.unitPrice)<=0)throw Error('人民币单价必须大于零');
      if(kind==='receipt'&&row.quarantineQty>row.qty)throw Error('隔离数量不能超过实收数量');
      const key=kind==='transport'?row.orderRef&&JSON.stringify([row.orderRef,row.sku,row.site,row.channel,row.warehouseName,row.packingNo]):kind==='factoryStock'?JSON.stringify([row.sku,row.batchNo]):kind==='dispatchNotice'?JSON.stringify([row.noticeNo,row.sku]):kind==='costTicket'?`${row.businessKey}|${row.lineKey}`:kind==='inventory'?`${row.site}|${row.channel}|${row.sku}`:kind==='inbound'?`${row.receiptNo}|${row.sku}|${row.site}|${row.channel}`:kind==='sales'?null:row.itemId||row.sku;
      if(key&&seen.has(key))throw Error('与文件中的其他行重复，请合并明细后导入');
      if(key)seen.add(key);
      rows.push(row);
    }catch(error){errors.push({row:rowNumber,message:error.message});}
  });
  return {rows,errors};
}
export function parseImportGrid(kind,grid,defaults={},limits={}){
  const schema=IMPORT_SCHEMAS[kind];
  if(!schema)throw Error('不支持的导入类型');
  const headerIndex=grid.findIndex(row=>row.some(v=>!blank(v)));
  if(headerIndex<0)throw Error('工作表为空');
  const headers=grid[headerIndex].map(headerKey),mapping={};
  for(const c of schema.columns){
    const matches=headers.map((h,i)=>c.aliases.some(a=>headerKey(a)===h)?i:-1).filter(i=>i>=0);
    if(matches.length>1)throw Error(`${c.label}存在多个匹配列，请保留一列`);
    if(!matches.length&&c.required&&blank(defaults[c.key]))throw Error(`未找到“${c.label}”列，请使用模板或修改表头`);
    mapping[c.key]=matches[0];
  }
  const input=grid.slice(headerIndex+1).flatMap((values,index)=>{
    if(values.every(blank))return [];
    return [{...Object.fromEntries(schema.columns.map(c=>[c.key,values[mapping[c.key]]??''])),_row:headerIndex+index+2}];
  });
  return validateImportRows(kind,input,defaults,limits);
}
export function readImportSheet(XLSX,kind,workbook,name,defaults={},limits={}){
  const ws=workbook.Sheets[name];
  if(!ws)throw Error('工作表不存在');
  const fullRef=ws['!fullref']||ws['!ref'];
  const range=fullRef?XLSX.utils.decode_range(fullRef):null;
  if(range&&(range.e.r-range.s.r>Math.max(5000,limits.maxRows??0)||range.e.c-range.s.c>100))throw Error('工作表范围过大，请仅保留需要导入的明细');
  if(Object.values(ws).some(cell=>cell&&typeof cell==='object'&&'f' in cell))throw Error('导入表中含公式，请先复制并粘贴为数值后重试');
  const grid=XLSX.utils.sheet_to_json(ws,{header:1,defval:'',raw:false,blankrows:true,range:kind==='dispatchNotice'?0:undefined});
  if(kind==='dispatchNotice'){
    const headerIndex=grid.findIndex(row=>row.some(v=>!blank(v))),column=IMPORT_SCHEMAS.dispatchNotice.columns.find(c=>c.key==='shippingDate');
    const index=grid[headerIndex]?.findIndex(v=>column.aliases.some(a=>headerKey(a)===headerKey(v)));
    if(index>=0)for(let r=headerIndex+1;r<grid.length;r++){
      const cell=ws[XLSX.utils.encode_cell({r,c:index})];
      if(cell?.t==='n'){
        const d=XLSX.SSF.parse_date_code(cell.v,{date1904:Boolean(workbook.Workbook?.WBProps?.date1904)});
        if(d)grid[r][index]=`${String(d.y).padStart(4,'0')}-${String(d.m).padStart(2,'0')}-${String(d.d).padStart(2,'0')}`;
      }else{const d=/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(String(grid[r][index]??'').trim());if(d)grid[r][index]=`${d[1]}-${d[2].padStart(2,'0')}-${d[3].padStart(2,'0')}`;}
    }
  }
  return parseImportGrid(kind,grid,defaults,limits);
}
// Match against the current order/batch, never accept an arbitrary item ID.
export function matchImportItems(rows,items,quantityKey='remaining'){
  const used=new Set();
  return rows.map(row=>{
    const matches=items.filter(item=>row.itemId?item.id===row.itemId&&item.sku===row.sku:item.sku===row.sku);
    if(matches.length!==1)throw Error(`第${row._row}行：${row.sku}不存在于当前单据，或存在多条同SKU明细，请填写模板中的明细编号`);
    const item=matches[0];
    if(used.has(item.id))throw Error(`第${row._row}行：明细重复`);
    if(row.qty>Number(item[quantityKey]))throw Error(`第${row._row}行：${row.sku}最多可填写${item[quantityKey]}件`);
    used.add(item.id);return {...row,itemId:item.id};
  });
}
export function groupInboundRows(rows){
  const groups=new Map(),batches=new Map();
  for(const row of rows){
    let group=groups.get(row.receiptNo);
    if(group&&['proofRef','businessDate','site','note'].some(key=>group[key]!==row[key]))throw Error(`第${row._row}行：同一到仓单号的站点、实际到仓日期、凭证和入库说明必须一致`);
    if(!group){group={receiptNo:row.receiptNo,businessDate:row.businessDate,site:row.site,proofRef:row.proofRef,note:row.note,_row:row._row,totalQty:0,items:[]};groups.set(row.receiptNo,group);}
    let item=group.items.find(i=>i.sku===row.sku);
    if(item&&item.sourceBatch!==row.sourceBatch)throw Error(`第${row._row}行：同单同SKU的关联批次必须一致`);
    if(!item){item={sku:row.sku,name:row.name,sourceBatch:row.sourceBatch,totalQty:0,allocations:[]};group.items.push(item);}
    if(row.sourceBatch){if(batches.has(row.sourceBatch)&&batches.get(row.sourceBatch)!==row.sku)throw Error('同一历史生产批次只能对应一个SKU');batches.set(row.sourceBatch,row.sku);}
    group.totalQty+=row.qty;item.totalQty+=row.qty;item.allocations.push({...row});
    if(!Number.isSafeInteger(group.totalQty)||group.totalQty>1_000_000_000)throw Error(`第${row._row}行：到仓单总数不能超过1,000,000,000`);
  }
  return [...groups.values()];
}
