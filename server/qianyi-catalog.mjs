// QERP OpenAPI 商品 1.5–1.9 https://open.qianyierp.com/zh-CN/erp/sku.html
// These are reference snapshots only. Do not apply catalog prices to order costs.
export const catalogServices=Object.freeze({
 QUERY_SYS_SKU_LIST_SKU:'sku',QUERY_SKU_CATEGORY_LIST:'sku_category',QUERY_SKU_PROPERTY_LIST:'skuProperty',
 QUERY_SPU_ATTRIBUTE_LIST:'spuAttribute',GET_SPU_ATTRIBUTE:'spuAttribute',QUERY_SPU_CODE:'spu',QUERY_SPU_INFO:'spu'
});

function requireInput(ok,message){
 if(!ok)throw Object.assign(Error(message),{status:400,code:'CATALOG_INPUT'});
}
function check(ok){
 if(!ok)throw Object.assign(Error('千易商品数据不完整、范围不符或存在重复，请重新核对'),{status:502,code:'INVALID_CATALOG'});
}
const array=v=>{check(Array.isArray(v));return v;};
const field=v=>{check(typeof v==='string'&&v.trim()&&v.length<=512&&!/\p{Cc}/u.test(v));return v.trim();};
const id=v=>{check((typeof v==='string'||Number.isSafeInteger(v))&&/^\d{1,24}$/.test(String(v)));return String(v);};
const optional=v=>v==null||v===''?null:field(v);
const amount=v=>{
 if(v==null||v==='')return null;
 check((typeof v==='number'||typeof v==='string'&&/^[+-]?\d+(?:\.\d+)?$/.test(v)&&v.length<=40)
  &&Math.abs(Number(v))<=Number.MAX_SAFE_INTEGER);
 return v;
};
function unique(seen,key){check(!seen.has(key));seen.add(key);return key;}

async function categories({c}){
 const tree=await c.query('QUERY_SKU_CATEGORY_LIST',{});
 const rows=[],seen=new Set();
 function walk(nodes,parentId,path){
  for(const item of array(nodes)){
   const key=unique(seen,id(item.id)),name=field(item.name),level=path.length+1;
   check(level<=3&&Number(item.level)===level&&id(item.parentId)===parentId&&key!=='0');
   const names=[...path,name];
   rows.push({id:key,name,level,path:names.join(' / '),hsCode:optional(item.hsCode)});
   if(item.childList!=null)walk(item.childList,key,names);
  }
 }
 walk(tree.result,'0',[]);
 return rows;
}

async function properties({c}){
 const rows=[];
 for(const [type,label] of Object.entries({UNIT:'单位',BRAND:'品牌',SALE_STATUS:'销售状态',CUSTOM:'自定义分类'})){
  const seen=new Set();
  for(const item of await c.list('QUERY_SKU_PROPERTY_LIST',{type},10,200)){
   check(item.type===type);
   rows.push({type:label,id:unique(seen,id(item.id)),name:field(item.name),nameEN:optional(item.nameEN)});
  }
 }
 return rows;
}

async function attributes({c}){
 const seen=new Set();
 const rows=await c.list('QUERY_SPU_ATTRIBUTE_LIST',{},10,200);
 return rows.map(x=>({id:unique(seen,id(x.id)),name:field(x.name),values:array(x.values).map(field).join('、')}));
}

async function attributeDetail({c,text}){
 const value=typeof text==='string'?text.trim():'';
 requireInput(/^[1-9]\d{0,15}$/.test(value)&&Number.isSafeInteger(Number(value)),'请输入 SPU 属性列表中的属性 ID');
 const data=await c.query('GET_SPU_ATTRIBUTE',{id:Number(value)});
 const item=data.result??data;
 check(id(item.id)===value);
 const name=field(item.name),values=new Set(array(item.values).map(field)),seen=new Set();
 const result=array(item.attributeValues).map(entry=>{
  const v=unique(seen,field(entry.value));
  check(values.has(v)&&typeof entry.related==='boolean');
  return {id:value,name,value:v,related:entry.related?'已引用':'未引用'};
 });
 check(seen.size===values.size);
 return result;
}

function variant(spu,sku){
 const category=[sku,spu].map(x=>[x?.categoryName1,x?.categoryName2,x?.categoryName3].map(optional).filter(Boolean).join(' / ')).find(Boolean);
 const spec=sku?array(sku.attributeValues).map(a=>[optional(a.name),optional(a.value)].filter(Boolean).join(' ')).filter(Boolean).join(' · '):null;
 return {
  spu:field(spu.spu),title:field(spu.title),category:category||null,brand:optional(spu.brandName),
  sku:sku?field(sku.sku):null,skuTitle:sku?field(sku.title):null,spec:spec||null,
  purchaseCost:amount(sku?.purchaseCost),purchaseCostUnit:optional(sku?.purchaseCostUnit),
  price:amount(sku?.price),priceUnit:optional(sku?.priceUnit)
 };
}
async function spuCatalog({c}){
 const seen=new Set(),skuSeen=new Set(),rows=[];
 const codes=(await c.list('QUERY_SPU_CODE',{},25,200)).map(x=>unique(seen,field(x.spu)));
 // Do not rely on response order. Missing detail rows can indicate a changed catalog.
 for(let i=0;i<codes.length;i+=200){
  const spuList=codes.slice(i,i+200),pending=new Set(spuList);
  const details=await c.query('QUERY_SPU_INFO',{spuList});
  for(const spu of array(details.result)){
   check(pending.delete(field(spu.spu)));
   if(!array(spu.skus).length)rows.push(variant(spu,null));
   for(const sku of spu.skus){
    unique(skuSeen,field(sku.sku));
    rows.push(variant(spu,sku));
   }
  }
  check(!pending.size);
 }
 return rows;
}

async function onlineSku({c,text,shops}){
 const [shopId,...ids]=typeof text==='string'?text.trim().split(/[,，\s]+/):[];
 requireInput(shopId&&ids.length>=1&&ids.length<=5&&ids.every(v=>/^[\w.-]{1,128}$/.test(v))&&new Set(ids).size===ids.length,
  '请输入店铺 ID 和 1 至 5 个不同的线上 SKU ID，以空格隔开');
 const shop=shops?.find(s=>String(s.id)===shopId&&(s.active===1||s.active===true));
 requireInput(shop&&['TikTok','Shopee'].includes(shop.channel)&&shop.name,'请选择已启用的千易店铺');
 const platform=shop.channel.toUpperCase(),shopName=field(shop.name);
 requireInput(shops.filter(s=>s.channel===shop.channel&&s.name?.trim()===shopName).length===1,'同平台店名重复，请先核对店铺');
 const data=await c.query('QUERY_SYS_SKU_LIST_SKU',{platform,shopName,skuExtDTOList:ids.map(onlineSkuId=>({onlineSkuId}))});
 const result=data.result??data;
 check(result.platform===platform&&result.shopName===shopName);
 const matched=new Map();
 for(const item of array(result.skuExtDTOList)){
  const code=field(item.onlineSkuId);
  check(ids.includes(code)&&!matched.has(code));
  const parts=array(item.singleSkuList??[]).map(x=>[field(x.sku),amount(x.quantity)].filter(v=>v!=null).join(' × '));
  matched.set(code,{sku:field(item.sku),title:field(item.skuName),parts:parts.join('、')||null});
 }
 return ids.map(onlineSkuId=>({shopId,shopName,onlineSkuId,...(matched.get(onlineSkuId)??{sku:null,title:null,parts:null}),
  status:matched.has(onlineSkuId)?'已匹配':'未返回映射'}));
}

export const catalogFeeds=[
 {key:'catalogCategories',label:'商品分类树',load:categories,columns:{path:'分类路径',level:'层级',id:'分类 ID',name:'分类名称',hsCode:'海关编码'}},
 {key:'catalogProperties',label:'商品基础属性',load:properties,columns:{type:'类型',name:'名称',nameEN:'英文名称',id:'属性 ID'}},
 {key:'catalogAttributes',label:'SPU 规格属性',load:attributes,columns:{name:'属性',id:'属性 ID',values:'可选值'}},
 {key:'catalogSpu',label:'SPU 与 SKU 对照',load:spuCatalog,columns:{spu:'SPU',title:'款名',sku:'SKU',skuTitle:'商品名称',spec:'规格',brand:'品牌',category:'分类',
  purchaseCost:'参考采购成本',purchaseCostUnit:'成本币种',price:'默认售价',priceUnit:'售价币种'}},
 {key:'catalogAttributeDetail',label:'SPU 属性引用',lookup:true,placeholder:'请输入 SPU 属性 ID',load:attributeDetail,
  columns:{id:'属性 ID',name:'属性',value:'属性值',related:'引用情况'}},
 {key:'catalogOnlineSku',label:'线上 SKU 映射',lookup:true,placeholder:'店铺 ID 空格 线上 SKU ID（最多 5 个）',load:onlineSku,
  columns:{shopId:'店铺 ID',shopName:'店铺',onlineSkuId:'线上 SKU ID',status:'核对状态',sku:'系统 SKU',title:'商品名称',parts:'组合品明细'}}
];
