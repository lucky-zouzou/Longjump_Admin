import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,createHash} from 'node:crypto';
import {unzipSync,strFromU8} from 'fflate';
import {fixture} from './fixtures.mjs';
import {actWhatsApp,readWhatsApp} from '../lib/whatsapp-sales.mjs';
import {priorities} from '../lib/whatsapp-priorities.mjs';
import {handleWhatsAppWebhook} from '../lib/whatsapp-webhook.mjs';
import {readWhatsAppConfig} from '../server/whatsapp-config.mjs';
import {readWholesale,indonesiaDate} from '../lib/wholesale.mjs';
import {mutateWebsiteLead,readWebsiteLeads,receiveWebsiteInquiry} from '../lib/website-leads.mjs';
import {readWorkspaceRoute,workspaceUrl} from '../lib/workspace-model.mjs';

const peer='6281200000',url='https://company.example/api/whatsapp/webhook';
const config={enabled:true,allowSend:true,wabaId:'123',phoneNumberId:'456',accessToken:'test-token-fake',apiVersion:'v23.0',
 appSecret:'test-app-secret',verifyToken:'test-verify-token',template:{name:'izin',approved:true,body:'Halo Kak',language:'id'}};
const packet={type:'quote',items:[{sku:'BAG-A',qty:2,version:1,price:1},{sku:'BAG-B',qty:1,version:1}]};
function setup(t){
 const f=fixture();
 t.after(()=>f.sqlite.close());
 let now=Date.now();
 const user=f.users.sales;
 const env={DB:f.db,readWhatsAppConfig:()=>config};
 const incoming=(id='wamid.input',body='Halo',from=peer,stamp=now)=>({messages:[{from,id,type:'text',timestamp:String(Math.floor(stamp/1000)),text:{body}}]});
 const post=async(data,{secret=config.appSecret,line=config.phoneNumberId,waba=config.wabaId}={})=>{
  const body=JSON.stringify({object:'whatsapp_business_account',entry:[{id:waba,changes:[{field:'messages',value:{
   messaging_product:'whatsapp',metadata:{phone_number_id:line},...data}}]}]});
  const signature='sha256='+createHmac('sha256',secret).update(body).digest('hex');
  return handleWhatsAppWebhook(new Request(url,{method:'POST',body,headers:{'x-hub-signature-256':signature}}),env,now);
 };
 const calls=[];
 const fetcher=async(url,options)=>{
  calls.push({url,options});
  if(url.endsWith('/media'))return Response.json({id:'1234'});
  return Response.json({messages:[{id:'wamid.sent'+calls.length}]});
 };
 const picture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
 const photos=()=>['BAG-A','BAG-B'].forEach(sku=>{
  f.sqlite.prepare('INSERT INTO product_profile_files(id,sku,object_key,sha256,name,content_type,size,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
   .run('img-'+sku,sku,'private/'+sku,createHash('sha256').update(picture).digest('hex'),'internal.png','image/png',picture.byteLength,user.id,user.name,new Date().toISOString());
 });
 const options={clock:()=>now,fetcher,bucket:{get:async()=>({body:picture})}};
 const list=(u=user,key='',settings=config)=>readWhatsApp(f.db,u,key,settings,now);
 const act=async(action,input={},u=user,settings=config,opts=options)=>{
  const key=(await list(user)).contacts[0]?.key;
  return actWhatsApp(f.db,u,{action,key,peer,...input},settings,opts);
 };
 const consent=()=>act('consent',{text:'customer consent recorded',confirmed:true});
 const send=(id,opts)=>act('send',{id,confirmed:true},user,config,opts);
 const inbox=()=>list(user,'c:'+f.orderRow(f.order).customer_id);
 const customer=async()=>{f.order=await f.create();return f.order};
 return Object.assign(f,{list,post,incoming,consent,send,act,env,calls,user,inbox,customer,options,photos,advance:ms=>now+=ms,clock:options.clock});
}

test('WhatsApp disabled by default, verify token, signature, phone-line scope, replay and owner isolation',async t=>{
 const f=setup(t);
 const challenge=new Request(url+'?hub.mode=subscribe&hub.challenge=901&hub.verify_token='+config.verifyToken);
 assert.equal((await handleWhatsAppWebhook(challenge,{})).status,404);
 assert.equal((await handleWhatsAppWebhook(new Request(url,{method:'POST',body:'x',headers:{'content-length':'2097153'}}),f.env)).status,413);
 assert.equal(await (await handleWhatsAppWebhook(challenge,f.env)).text(),'901');
 assert.equal((await handleWhatsAppWebhook(new Request(url+'?hub.mode=subscribe&hub.challenge=123'),f.env)).status,403);
 assert.throws(()=>readWhatsAppConfig('public/bad-config.json'),{status:503});
 await f.customer();
 assert.equal((await f.post(f.incoming(),{secret:'invalid'})).status,403);
 await f.post(f.incoming(),{line:'other'});
 await f.post(f.incoming(),{waba:'other'});
 assert.equal((await f.inbox()).timeline.length,0);
 for(let i=0;i<2;i++)assert.equal((await f.post(f.incoming())).status,200);
 const inbox=await f.inbox();
 assert.equal(inbox.timeline.length,1);assert.equal(inbox.windowOpen,true);assert.equal(inbox.consent,false);
 assert.equal((await f.list(f.users.sales2)).contacts.length,0);
 await assert.rejects(f.list(f.users.sales2,inbox.contact.key),{status:403});
 await assert.rejects(f.list(f.users.finance),{status:403});
 await assert.rejects(f.list({...f.user,site:'马来西亚'}),{status:403});
 assert.equal((await f.list(f.users.admin)).contacts.length,1);
 assert.ok(!JSON.stringify(await f.list()).includes(config.accessToken));
 assert.throws(()=>f.sqlite.exec('DELETE FROM whatsapp_events'),/immutable/);
});

test('同号老客不合并，陌生号仅生成一次待分配询盘并沿用询盘负责人',async t=>{
 const f=setup(t);
 await f.customer();
 await f.create({who:f.users.sales2});
 await f.post(f.incoming());
 assert.equal((await f.list()).contacts.length,0);
 const admin=await f.list(f.users.admin);
 assert.equal(admin.contacts[0].blocked,'ambiguous');
 await f.post(f.incoming('wamid.new','Halo pembeli','62888888888'));
 await f.post(f.incoming('wamid.new','Halo pembeli','62888888888'));
 await f.post(f.incoming('wamid.new2','Halo lagi','62888888888'));
 const leads=f.sqlite.prepare("SELECT * FROM website_leads WHERE source='whatsapp'").all();
 assert.equal(leads.length,1);assert.equal(leads[0].owner_id,null);
 assert.equal((await f.list()).contacts.length,0);
 f.sqlite.prepare("UPDATE website_leads SET owner_id=? WHERE id=?").run(f.user.id,leads[0].id);
 const c=(await f.list()).contacts[0];
 assert.equal(c.leadId,leads[0].id);assert.equal((await f.list(f.user,c.key)).timeline.length,2);
});

test('授权、客户退订、服务窗口、模板、预览和重复发送限制在服务端执行',async t=>{
 const f=setup(t);
 await f.customer();
 await f.post(f.incoming());
 const preview=()=>f.act('preview',{type:'message',text:'Halo Kak'});
 const before=await preview();
 await assert.rejects(f.send(before.id),/授权/);
 await f.consent();
 await assert.rejects(f.send(before.id),/授权/);
 const msg=await preview();
 await assert.rejects(f.act('send',{id:msg.id,confirmed:false}),/确认/);
 await assert.rejects(f.act('send',{id:msg.id,confirmed:true},f.users.sales2),/预览/);
 await assert.rejects(f.act('send',{id:msg.id,confirmed:true},f.user,{}),/开通/);
 await assert.rejects(f.act('send',{id:msg.id,confirmed:true},f.user,{...config,allowSend:false}),/开通/);
 await f.post(f.incoming('wamid.stop','STOP!'));
 assert.equal((await f.inbox()).consent,false);
 await assert.rejects(f.send(msg.id),/授权/);
 await f.consent();
 f.advance(86400000);
 const late=await preview();
 assert.equal(late.canSend,false);
 await assert.rejects(f.send(late.id),/模板/);
 const tpl=await f.act('preview',{type:'template',text:'forged'});
 assert.equal(f.calls.length,0);
 await f.send(tpl.id);
 await assert.rejects(f.send(tpl.id));
 const req=JSON.parse(f.calls[0].options.body);
 assert.equal(req.type,'template');assert.equal(req.to,peer);assert.equal(req.template.name,'izin');
 assert.doesNotMatch(f.calls[0].options.body,/forged/);
 assert.equal(f.calls.length,1);
});

test('服务端按已发布报价及可接单库存生成带图文件，客户确认后仅带入订单草稿，状态不回退',async t=>{
 const f=setup(t);
 await f.customer();await f.post(f.incoming());await f.consent();
 await assert.rejects(f.act('preview',packet),/主图/);
 f.photos();
 await assert.rejects(f.act('preview',{...packet,items:[{sku:'BAG-A',version:2,qty:2}]}),/报价/);
 await assert.rejects(f.act('preview',{...packet,items:[{sku:'BAG-A',version:1,qty:200}]}),/库存/);
 const msg=await f.act('preview',packet);
 assert.equal(msg.canSend,true);assert.equal(msg.packet.items[0].standardPrice,100000);
 assert.match(msg.packet.text,/300\.000/);
 assert.doesNotMatch(JSON.stringify(msg),/minimum|90000|object_key|internal/);
 await f.send(msg.id);
 assert.equal(f.calls.length,2);
 const [media,send]=f.calls;
 assert.match(media.url,/^https:\/\/graph.facebook.com\/v23.0\/456\/media$/);
 const files=unzipSync(new Uint8Array(await media.options.body.get('file').arrayBuffer()));
 assert.ok(files['xl/media/photo1.png']);assert.ok(files['xl/media/photo2.png']);
 const sheet=strFromU8(files['xl/worksheets/sheet1.xml']);
 assert.match(sheet,/Penawaran Harga/);assert.match(sheet,/2 pcs/);assert.doesNotMatch(sheet,/90000|internal|sales-1|private/);
 const request=JSON.parse(send.options.body);
 assert.equal(request.document.id,'1234');assert.equal(request.to,peer);
 assert.doesNotMatch(send.options.body,/private|img-BAG|90000/);
 const receipt=status=>({statuses:[{id:'wamid.sent2',recipient_id:peer,status,timestamp:String(Math.floor(f.clock()/1000))}]});
 for(const s of ['read','sent','sent'])await f.post(receipt(s));
 assert.equal((await f.inbox()).timeline.find(m=>m.id===msg.id).status,'read');
 const draft=await f.act('draft',{id:msg.id,confirmed:true,text:'客户已确认选款'});
 assert.equal(draft.seed.whatsappItems.length,2);
 assert.equal(draft.seed.whatsappItems[0].unitPrice,'100000');
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM wholesale_orders').get().n,1);
 f.stock('BAG-A',0,0);
 await assert.rejects(f.act('draft',{id:msg.id,confirmed:true,text:'重试核对订单'}),/库存/);
});

test('报价过期、撤销归属、上传期间退订或发送超时均不自动重发',async t=>{
 const f=setup(t);
 await f.customer();f.photos();await f.post(f.incoming());await f.consent();
 const msg=await f.act('preview',packet);
 f.stock('BAG-A',0,0);await assert.rejects(f.send(msg.id),/库存/);assert.equal(f.calls.length,0);
 f.stock('BAG-A',10,10);
 await assert.rejects(f.send(msg.id,{...f.options,fetcher:async(...args)=>{
  await f.post(f.incoming('wamid.stop','berhenti'));
  return f.options.fetcher(...args);
 }}),/授权/);
 assert.equal(f.calls.length,1);
 await f.consent();
 const order=await f.act('preview',{type:'message',text:'Terima kasih'});
 let calls=0;
 await assert.rejects(f.send(order.id,{...f.options,fetcher:async()=>{calls++;throw Error('network')}}),/勿重复/);
 await assert.rejects(f.send(order.id));
 assert.equal(calls,1);
 const final=await f.act('preview',packet);
 f.sqlite.prepare('UPDATE wholesale_customers SET sales_user_id=?').run(f.users.sales2.id);
 await assert.rejects(f.send(final.id),{status:403});
 assert.equal((await f.list()).contacts.length,0);
});

test('跟进排序只使用净成交、已发货应收及可售常购款',async t=>{
 const f=setup(t);
 const id=await f.create({businessDate:'2026-11-01'});
 await f.approve(id);await f.ship(id,5,'2026-11-02');
 const data=await readWholesale(f.db,f.user,indonesiaDate().slice(0,7));
 const prior=await readWholesale(f.db,f.user,'2026-10');
 assert.equal(prior.dashboard.quantity,0);
 assert.equal(prior.orders[0].shipments[0].business_date,'2026-11-02');
 const [crossMonth]=priorities((await f.list()).contacts,prior.orders,prior.catalog.products,'2026-12-02');
 assert.equal(crossMonth.days,30);assert.equal(crossMonth.receivable,500000);
 const [c]=priorities((await f.list()).contacts,data.orders,data.catalog.products,'2026-12-02');
 assert.equal(c.days,30);assert.equal(c.reason,'due');assert.deepEqual(c.available,['BAG-A']);
 assert.equal(c.receivable,500000);
 assert.match(c.script,/pembayaran/);
 const reply=await f.act('preview',{type:'order',orderId:id});
 assert.match(reply.packet.text,/seluruh produk sudah dikirim/);
 const [paid]=priorities([c],data.orders.map(x=>({...x,financial:{...x.financial,receivable:0}})),data.catalog.products,'2026-12-02');
 assert.equal(paid.reason,'repeat');
});

test('从 WhatsApp 跳到询盘，分配和核实后转客户，原报价与新订单双向关联',async t=>{
 const f=setup(t);
 f.photos();
 await f.post(f.incoming());
 const {leadId}=(await f.list(f.users.admin)).contacts[0];
 const url=workspaceUrl({page:'wholesale',view:'leads',entity:leadId});
 const route=readWorkspaceRoute(new URL(url,'https://company.example').search);
 assert.equal(route.view,'leads');
 const open=user=>readWebsiteLeads(f.db,user,{source:'website',id:route.entity,listOnly:'0'});
 await assert.rejects(open(f.user),{status:404});
 const change=async(user,action,data)=>{
  const {detail}=await open(user);
  assert.equal(detail.id,leadId);assert.equal(detail.source,'whatsapp');
  return mutateWebsiteLead(f.db,user,{id:detail.id,version:detail.version,operationId:crypto.randomUUID(),action,...data});
 };
 await change(f.users.admin,'assign',{ownerId:f.user.id,reason:'核实销售归属'});
 await change(f.users.admin,'qualify',{country:'印尼',kind:'wholesale',reason:'核实批发需求'});
 const profile={phone:'+628111111111',name:'Fixture',contact:'Sari',companyShortName:'Toko',address:'Jl. Example 10',city:'Jakarta'};
 const follow=()=>change(f.user,'follow',{profile,status:'following',note:'客户核实资料'});
 await follow();
 assert.equal((await f.list()).contacts[0].blocked,'changed');
 await assert.rejects(f.act('preview',packet),{status:409});
 profile.phone='+'+peer;
 await follow();
 await f.consent();
 const prepared=await f.act('preview',packet);
 await f.send(prepared.id);
 const {customerId}=await change(f.user,'convert',{identityConfirmed:true,reason:'核对客户身份'});
 // Another converted web inquiry must never replace the original WhatsApp source.
 const alt=await receiveWebsiteInquiry(f.db,{schemaVersion:1,source:'loongjump-website',externalId:'LJ-ALT',revision:1,
   createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),details:{topic:'Grosir',contactType:'WhatsApp',name:'Sari',
   company:'Toko',country:'ID',city:'Jakarta',contact:'+'+peer}},'loongjump-website');
 f.sqlite.prepare("UPDATE website_leads SET owner_id=?,customer_id=?,profile_json=?,status='converted' WHERE id=?")
   .run(f.user.id,customerId,JSON.stringify(profile),alt.leadId);
 f.sqlite.prepare("INSERT INTO website_lead_events VALUES(?,?,?,?,?,?,?)")
   .run(crypto.randomUUID(),alt.leadId,'follow',f.user.id,'Sales',JSON.stringify({status:'quoted'}),new Date().toISOString());
 const conversation=await f.list(f.user,'c:'+customerId);
 assert.ok(conversation.timeline.find(e=>e.id===prepared.id));
 const {seed}=await f.act('draft',{id:prepared.id,confirmed:true,text:'已确认款式数量'});
 assert.equal(seed.customerId,customerId);
 assert.equal(seed.websiteLeadId,leadId);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM wholesale_orders').get().n,0);
 const order=await f.call(f.user,'orderCreate',{customerId,websiteLeadId:seed.websiteLeadId,note:seed.note,saleType:'cash',
  site:'印尼',businessDate:indonesiaDate(),paymentTerms:'prepaid',items:seed.whatsappItems});
 assert.equal(f.orderRow(order.id).website_lead_id,leadId);
 assert.equal((await open(f.user)).orders[0].id,order.id);
});

test('过期预览与并发重发不出站，晚到的回执可查明超时消息状态',async t=>{
 const f=setup(t);
 await f.customer();await f.post(f.incoming());await f.consent();
 const preview=()=>f.act('preview',{type:'message',text:'Terima kasih'});
 const old=await preview();
 f.advance(600000);await assert.rejects(f.send(old.id),/预览已过期/);
 const a=await preview(),b=await preview();
 const sent=await Promise.allSettled([f.send(a.id),f.send(b.id)]);
 assert.equal(sent.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(f.calls.length,1);
 const c=await f.act('preview',{type:'message',text:'Boleh kami bantu?'});
 await assert.rejects(f.send(c.id,{...f.options,fetcher:async()=>{throw Error('timeout')}}),/勿重复/);
 await f.post({statuses:[{id:'wamid.late',recipient_id:peer,status:'delivered',timestamp:String(Math.floor(f.clock()/1000)),biz_opaque_callback_data:c.id}]});
 assert.equal((await f.inbox()).timeline.find(m=>m.id===c.id).status,'delivered');
});

test('仅有成功回执的报价进入已报价未下单，预览、受理、失败和无关订单均不误判',async t=>{
 const f=setup(t);
 await f.customer();f.photos();f.advance(120000);await f.post(f.incoming());await f.consent();
 const data=await readWholesale(f.db,f.user,indonesiaDate().slice(0,7));
 const check=async(extra=[])=>priorities((await f.list()).contacts,[...data.orders,...extra],data.catalog.products,indonesiaDate())[0];
 const msg=await f.act('preview',packet);
 assert.equal((await check()).lastQuote,undefined);
 await f.send(msg.id);
 assert.equal((await check()).lastQuote,undefined);
 const status=(id,status)=>f.post({statuses:[{id:'wamid.sent'+id,recipient_id:peer,status,timestamp:String(Math.floor(f.clock()/1000))}]});
 await status(2,'failed');await status(2,'sent');
 assert.equal((await check()).lastQuote,undefined);
 f.advance(660000);
 const quote=await f.act('preview',packet);
 const at=f.clock();
 await f.send(quote.id);
 f.advance(3600000);
 await status(4,'delivered');
 const waiting=await check();
 assert.equal(waiting.reason,'quoted');
 assert.equal(waiting.lastQuote.at,at);
 assert.ok(waiting.tags.includes('quoted'));assert.ok(!waiting.tags.includes('lead'));
 assert.match(waiting.script,/penawaran/);
 const order={customer_id:waiting.customerId,site:'印尼',status:'approved',items:[{sku:'BAG-A'}],
  created_at:new Date(f.clock()).toISOString(),business_date:new Date(f.clock()+25200000).toISOString().slice(0,10)};
 assert.ok((await check([{...order,items:[{sku:'OTHER'}]},{...order,status:'rejected'},{...order,status:'cancelled'},
   {...order,business_date:'2020-12-01'},{...order,customer_id:'other'},{...order,created_at:new Date(at-1000).toISOString()}])).tags.includes('quoted'));
 assert.ok(!(await check([order])).tags.includes('quoted'));
 assert.ok(!(await check([{...order,note:'WhatsApp · '+quote.id+' · 对话确认'}])).tags.includes('quoted'));
});

test('网站询盘标记已报价后保留真实时间，转客户带入关联订单后退出报价跟进',async t=>{
 const f=setup(t);
 const source='loongjump-website',now=new Date().toISOString();
 const {leadId}=await receiveWebsiteInquiry(f.db,{schemaVersion:1,source,externalId:'LJ-PROSPECT',revision:1,createdAt:now,updatedAt:now,
  details:{topic:'Grosir',contactType:'WhatsApp',name:'Sari',company:'Toko',country:'ID',city:'Jakarta',contact:'+'+peer}},source);
 const change=async(actor,action,props)=>{
  const {detail}=await readWebsiteLeads(f.db,actor,{id:leadId});
  return mutateWebsiteLead(f.db,actor,{action,id:leadId,operationId:crypto.randomUUID(),version:detail.version,...props});
 };
 await change(f.users.admin,'assign',{ownerId:f.user.id,reason:'测试分配负责人'});
 await change(f.user,'follow',{profile:{name:'Toko',companyShortName:'Toko',contact:'Sari',city:'Jakarta',address:'Jl. Test 1',phone:'+'+peer},
  status:'quoted',note:'客户已收到报价'});
 const [lead]=(await f.list()).contacts;
 assert.equal(lead.leadId,leadId);
 assert.equal((await f.list(f.users.sales2)).contacts.length,0);
 const [prospect]=priorities([lead],[],[],indonesiaDate());
 assert.equal(prospect.reason,'quoted');assert.ok(!prospect.tags.includes('lead'));
 assert.equal(prospect.lastQuote.source,'lead');assert.ok(prospect.lastQuote.at);
 await change(f.user,'convert',{identityConfirmed:true,reason:'核实客户身份'});
 const [customer]=(await f.list()).contacts;
 assert.equal(customer.lastQuote.at,prospect.lastQuote.at);
 assert.equal(customer.leadId,undefined);
 const order={customer_id:customer.customerId,site:'印尼',status:'pending',items:[],created_at:new Date().toISOString(),website_lead_id:leadId};
 const [closed]=priorities([customer],[order],[],indonesiaDate());
 assert.ok(!closed.tags.includes('lead'));assert.ok(!closed.tags.includes('quoted'));
});
