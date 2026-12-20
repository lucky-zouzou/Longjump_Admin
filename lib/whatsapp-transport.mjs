import {readProductImage} from './product-information-files.mjs';
import {quoteWorkbook} from './wholesale-quote-workbook.mjs';
import {fail} from './whatsapp-core.mjs';

const xlsx='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
async function post(config,path,body,fetcher){
 if(config.enabled!==true||config.allowSend!==true||!config.accessToken||!/^v[1-9]\d*\.\d+$/.test(config.apiVersion)||!/^\d+$/.test(config.phoneNumberId))
  fail('WhatsApp 未配置 / Belum dikonfigurasi',409);
 const headers={Authorization:'Bearer '+config.accessToken};
 if(typeof body==='string')headers['Content-Type']='application/json';
 const response=await fetcher('https://graph.facebook.com/'+config.apiVersion+'/'+config.phoneNumberId+'/'+path,
  {method:'POST',body,headers,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
 if(!response.ok||response.redirected)throw Object.assign(Error('WhatsApp service unavailable'),{rejected:response.status>=400&&response.status<500&&response.status!==408});
 return response.json();
}

export async function uploadQuote(db,bucket,actor,packet,config,fetcher){
 const items=[];
 let size=0;
 for(const row of packet.items){
  const f=await readProductImage(db,actor,row.photoId);
  if(f.sku!==row.sku||!['image/png','image/jpeg'].includes(f.content_type))fail(row.sku+' 请使用 JPEG/PNG 主图 / Gunakan JPEG atau PNG');
  const object=await bucket.get(f.object_key);
  if(!object)fail(row.sku+' 主图暂不可用 / Foto tidak tersedia');
  const photo=new Uint8Array(await new Response(object.body).arrayBuffer());
  size+=photo.byteLength;
  if(size>16*1024*1024)fail('图片合计超过 16 MB，请拆分 / Pisahkan penawaran');
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',photo))).map(n=>n.toString(16).padStart(2,'0')).join('');
  if(digest!==f.sha256)fail(row.sku+' 图片已变化 / Foto berubah',409);
  items.push({...row,name:row.name+' · '+row.qty+' pcs',photo,photoType:f.content_type});
 }
 const bytes=quoteWorkbook(items,{language:'id',date:packet.date});
 const form=new FormData();
 form.set('messaging_product','whatsapp');
 form.set('file',new Blob([bytes],{type:xlsx}),'LOONG-JUMP-Penawaran.xlsx');
 form.set('type',xlsx);
 const media=await post(config,'media',form,fetcher);
 if(typeof media.id!=='string'||!/^\d+$/.test(media.id))throw Error('Invalid media ID');
 return media.id;
}

export async function sendMessage(peer,packet,media,id,config,fetcher){
 const content=packet.type==='quote'?{type:'document',document:{id:media,filename:'LOONG-JUMP-Penawaran.xlsx',caption:packet.text}}:
  packet.type==='template'?{type:'template',template:{name:packet.name,language:{code:'id'}}}:
   {type:'text',text:{preview_url:false,body:packet.text}};
 const data=await post(config,'messages',JSON.stringify({messaging_product:'whatsapp',recipient_type:'individual',to:peer,
   biz_opaque_callback_data:id,...content}),fetcher);
 const wamid=data.messages?.[0]?.id;
 if(typeof wamid!=='string'||!wamid.startsWith('wamid.')||wamid.length>512)throw Error('No message confirmation');
 return wamid;
}
