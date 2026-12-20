import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {indonesiaDate} from '../lib/wholesale.mjs';
import {createBiteship} from '../server/biteship.mjs';

const day=indonesiaDate();
const when=()=>new Date(Date.now()+86400000).toISOString();
const loc={name:'Gudang A',kind:'warehouse',contact:'Test Gudang',id:'warehouse-1',phone:'081200000001',postal:'12440',address:'Jalan Test Gudang, 12440'};
const office={...loc,id:'office',kind:'office',name:'Office B',postal:'14560',address:'Jalan Test Office, 14560'};
const parcel={weight:1200,length:30,width:20,height:10};
async function setup(t){
  const f=fixture({workflowVersion:2}),{db,sqlite,users:u,change,call}=f;
  t.after(()=>sqlite.close());
  const query=(sql,...args)=>sqlite.prepare(sql).get(...args);
  const count=table=>query('SELECT count(*) n FROM '+table).n;
  const config={enabled:true,environment:'test',booking:true,webhookSecret:'test-only-webhook-secret',apiKey:'biteship_test.only-test',
    couriers:['jne'],locations:[loc,office]};
  const provider={price:13500,status:'confirmed',orders:[],queries:[],rates:0,requests:[]};
  const fetcher=async (url,init)=>{
    const path=url.replace('https://api.biteship.com/v1','');
    provider.requests.push({url,init});
    const payload=init.body?JSON.parse(init.body):{};
    if(path==='/rates/couriers'){
      provider.rates++;
      return Response.json({success:true,pricing:[{courier_code:'jne',courier_service_code:'ctc',price:provider.price,duration:'2 days',currency:'IDR',available_collection_method:['pickup']},
        {courier_code:'jne',courier_service_code:'drop',price:5000,currency:'IDR',available_collection_method:['drop_off']}]});
    }
    if(path==='/orders'){
      provider.orders.push(payload);
      if(provider.reject)return Response.json({success:false},{status:401});
      if(provider.timeout)throw Error(config.apiKey);
    }
    else if(path.startsWith('/orders/'))provider.queries.push(path);
    const index=path==='/orders'?provider.orders.length:Number(path.split('/').at(-1).slice(3));
    return Response.json({success:true,id:'BS-'+index,reference_id:provider.wrong?'other':provider.orders[index-1].reference_id,
      status:provider.status,price:provider.price,currency:'IDR',courier:{company:'jne',type:'ctc',waybill_id:'AWB-'+index,tracking_id:'TR-'+index}});
  };
  const service=createBiteship(db,{getConfig:()=>config,fetcher});
  const sale=async customer=>{
    const buyer=(await call(u.sales,'customerCreate',{name:customer,contact:'Test Name',phone:'081200000005',city:'Jakarta',address:'Jalan Test Address, 12240'})).id;
    return (await call(u.sales,'orderCreate',{customerId:buyer,businessDate:day,saleType:'cash',settlementMode:'prepaid',items:[{sku:'BAG-A',qty:5,unitPrice:100000}]})).id;
  };
  const id=await sale('TEST-A');
  const item=o=>query('SELECT * FROM wholesale_order_items WHERE order_id=?',o);
  const dispatch=async (id,source)=>{
    await change(u.supply,id,'orderApprove',{supplyUserId:u.supply.id,logisticsUserId:u.supply.id,stockBasisConfirmed:!source,reservationExpiresAt:when(),
      reason:'TEST 审核客户价格及库存',...(source?{transferConfirmed:true,transferSources:[{returnId:source,itemId:item(id).id,qty:5}]}:{})});
    await change(u.sales,id,'orderCustomerConfirm',{proofRef:'TEST 客户确认订单及结算'});
    await change(u.finance,id,'financeAdd',{kind:'receipt',amount:500000,reference:crypto.randomUUID(),businessDate:day,note:'TEST 实际到账核实'});
    await change(u.supply,id,'orderAssignWarehouse',{warehouseUserId:u.supply2.id,warehouse:loc.name,reason:'TEST 指定仓库执行'});
    const photo=crypto.randomUUID();
    sqlite.prepare("INSERT INTO wholesale_files(id,order_id,object_key,name,content_type,size,actor_id,created_at,purpose) VALUES (?,?,?,?,?,?,?,?,'shipment')")
      .run(photo,id,'test/'+photo,'TEST.png','image/png',100,u.supply2.id,new Date().toISOString());
    await change(u.supply2,id,'orderPack',{proofIds:[photo]});
  };
  const plan=(order=id)=>({action:'quote',orderId:order,version:f.orderRow(order).version,location:loc.id,postal:'12240',route:'warehouse',items:[{id:item(order).id,qty:5}],...parcel});
  const confirm=async(p=plan(),a=u.supply2)=>({...p,action:'book',confirmed:true,environment:'test',choice:(await service.mutate(a,p)).rates[0]});
  const book=(req,a=u.supply2)=>service.mutate(a,req);
  const pending=()=>service.list(u.supply2,{orderId:id});
  function webhook(body,delivery='test-id',secret=config.webhookSecret){
    return service.webhook(new Request('https://local.test/api/biteship/webhook',{method:'POST',
      headers:{'x-biteship-delivery-id':delivery,'x-loongjump-biteship':secret},body:body?JSON.stringify(body):''}));
  }
  const ship=(id,transfer=false)=>change(u.supply2,id,'orderShip',{items:[{itemId:item(id).id,qty:5}],businessDate:day,trackingNo:'AWB-'+provider.orders.length,
    carrier:'jne',handoverConfirmed:true,...(transfer?{transfer:true}:{warehouse:loc.name})});
  return {...f,query,u,id,dispatch,service,provider,config,plan,book,confirm,webhook,pending,count,sale,item,ship};
}

test('disabled by default, sales scope, IDR pickup rates only, no contact or API token in rates',async t=>{
  const f=await setup(t),{db,u,service,plan,config,provider,id}=f;
  const off=createBiteship(db,{getConfig:()=>({}),fetcher:async()=>assert.fail()});
  assert.equal((await off.list(u.sales)).enabled,false);
  await assert.rejects(off.mutate(u.sales,plan()),{status:409});
  for(const a of [u.sales2,u.malaysia,{...u.finance,financeMode:'scoped'}]){
    await assert.rejects(service.list(a,{orderId:id}),{status:403});
    await assert.rejects(service.mutate(a,plan()),{status:403});
  }
  const request={action:'estimate',origin:'12440',destination:'12240',value:500000,...parcel};
  await assert.rejects(service.mutate(u.sales,{...request,weight:-1}),{status:400});
  assert.equal((await service.mutate(u.sales,request)).rates.length,1);
  const result=await service.mutate(u.sales,plan());
  assert.equal(result.rates[0].price,13500);
  const {url,init}=provider.requests[1];
  assert.equal(url,'https://api.biteship.com/v1/rates/couriers');
  assert.equal(init.headers.Authorization,'Bearer '+config.apiKey);
  assert.equal(init.redirect,'error');
  assert.doesNotMatch(init.body,/Test Name|0812|Test Address/);
  assert.doesNotMatch(JSON.stringify([result,await service.list(u.sales,{orderId:id})]),/biteship_test|webhook-secret/);
  config.environment='live';
  await assert.rejects(service.mutate(u.sales,request),{status:503});
  assert.equal(provider.orders.length,0);
});

test('booking requires packed order, unchanged accepted price, designated staff, scoped route; simultaneous clicks cannot double-book',async t=>{
  const f=await setup(t),{confirm,book,u,id,dispatch,plan,provider,pending,count}=f;
  const earlier=await confirm(plan(),u.supply);
  await assert.rejects(book(earlier,u.supply),{status:409});
  await dispatch(id);
  await assert.rejects(book(earlier,u.supply),{status:409});
  await assert.rejects(book(await confirm(plan(),u.sales),u.sales),{status:403});
  const req=await confirm();
  for(const change of [{confirmed:false},{environment:'live'},{weight:2400},{route:'transfer'},{items:[{id:f.item(id).id,qty:6}]}])
    await assert.rejects(book({...req,...change}));
  provider.price++;
  await assert.rejects(book(req),/运费/);
  provider.price--;
  const before=count('inventory_movements');
  const saved=await Promise.allSettled([book(req),book(req)]);
  assert.equal(saved.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(provider.orders.length,1);
  const payload=provider.orders[0];
  assert.ok(payload.reference_id.startsWith('LJ-'));
  assert.equal(payload.items[0].value,500000);
  assert.equal(payload.items[0].quantity,1);
  assert.equal(payload.destination_contact_phone,'081200000005');
  assert.equal(payload.origin_postal_code,12440);
  assert.equal(payload.delivery_type,'now');
  assert.equal((await pending()).bookings[0].waybill,'AWB-1');
  assert.equal(count('wholesale_shipments'),0);
  assert.equal(count('inventory_movements'),before);
  await f.ship(id);
  assert.equal((await pending()).bookings[0].registered,true);
  assert.equal(count('wholesale_shipments'),1);
});

test('callbacks are authenticated and idempotent; only a matching independent read updates price and delivery evidence',async t=>{
  const f=await setup(t),{confirm,book,dispatch,id,provider,webhook,count,pending}=f;
  await dispatch(id);
  await book(await confirm());
  const body={event:'order.status',order_id:'BS-1',status:'delivered',order_price:1};
  await assert.rejects(webhook(body,'id','wrong'),{status:403});
  assert.equal((await webhook(null)).ok,true);
  assert.equal((await webhook({...body,order_id:'other'})).ignored,true);
  assert.equal(provider.queries.length,0);
  provider.status='in_transit';provider.price=15600;
  await webhook(body);
  assert.equal((await webhook(body)).replayed,true);
  assert.equal(provider.queries.length,1);
  let [b]=(await pending()).bookings;
  assert.equal(b.status,'in_transit');
  assert.equal(b.cost,15600);
  assert.equal(b.priceChanged,true);
  provider.wrong=true;
  await assert.rejects(webhook(body,'bad'),{status:409});
  provider.wrong=false;provider.status='delivered';
  await webhook(body,'ok');
  [b]=(await pending()).bookings;
  assert.equal(b.status,'delivered');
  assert.equal(b.receipt,false);
  assert.equal(count('wholesale_customer_receipts'),0);
  assert.equal(count('wholesale_finance_entries'),1);
  assert.equal(count('biteship_events'),3);
  assert.throws(()=>f.sqlite.exec('DELETE FROM biteship_events'),/immutable/);
});

test('network uncertainty preserves booking and recovery requires provider ID and exact reference',async t=>{
  const f=await setup(t),{confirm,book,dispatch,id,provider,u,service}=f;
  await dispatch(id);provider.timeout=true;
  const req=await confirm();
  const unknown=await book(req);
  assert.equal(unknown.status,'unknown');
  await assert.rejects(book(req));
  assert.equal(provider.orders.length,1);
  const p={action:'recover',reference:unknown.reference,providerId:'BS-1'};
  await assert.rejects(service.mutate(u.sales,p),{status:403});
  provider.wrong=true;
  await assert.rejects(service.mutate(u.admin,p),{status:409});
  provider.wrong=false;
  await service.mutate(u.supply2,p);
  assert.equal((await f.pending()).bookings[0].waybill,'AWB-1');
});

test('expired quotes cannot book, timers require opt-in and only read due shipments once, even when ticks overlap',async t=>{
  const {confirm,book,dispatch,id,provider,config,service,query,count}=await setup(t);
  await dispatch(id);
  const accepted=await confirm();
  let now=Date.now()+11*60000;
  t.mock.method(Date,'now',()=>now);
  await assert.rejects(book(accepted),{status:409});
  assert.equal(provider.orders.length,0);
  await book(await confirm());
  config.automatic=true;
  await service.tick();
  assert.equal(provider.queries.length,0);
  now+=30*60000;
  config.automatic=false;
  await service.tick();
  assert.equal(provider.queries.length,0);
  config.automatic=true;
  provider.status='delivered';
  await Promise.all([service.tick(),service.tick()]);
  now+=30*60000;
  await service.tick();
  assert.deepEqual(provider.queries,['/orders/BS-1']);
  assert.equal(query('SELECT source FROM biteship_events WHERE revision=2').source,'timer');
  assert.equal(provider.orders.length,1);
  assert.equal(count('wholesale_shipments'),0);
  assert.equal(count('wholesale_customer_receipts'),0);
});

test('return and office transfer have separate routes, use the original order, and never create duplicate stock changes',async t=>{
  const f=await setup(t),{confirm,book,dispatch,id,provider,u,plan,ship,item,sale,query}=f;
  await dispatch(id);
  await book(await confirm());
  await ship(id);
  const r={...plan(),route:'return',location:office.id};
  await book(await confirm(r));
  assert.equal(provider.orders[1].origin_postal_code,12240);
  assert.equal(provider.orders[1].destination_postal_code,14560);
  await f.change(u.supply2,id,'orderReturn',{itemId:item(id).id,qty:5,reason:'TEST 客户实际退回五件',proofRef:'AWB-2',businessDate:day,
    offsite:true,location:office.name,custodian:'TEST 保管人',receivedConfirmed:false,checked:true,resellable:true});
  const source=query('SELECT id FROM wholesale_returns WHERE order_id=?',id).id;
  const order=await sale('TEST-B');
  await dispatch(order,source);
  await assert.rejects(confirm(plan(order)),/实际仓库/);
  const transfer={...plan(order),route:'transfer',location:office.id,pickup:when().slice(0,16)};
  const before=f.count('inventory_movements');
  await book(await confirm(transfer));
  assert.equal(provider.orders[2].origin_postal_code,14560);
  assert.equal(provider.orders[2].delivery_type,'scheduled');
  await ship(order,true);
  assert.equal(f.count('inventory_movements'),before);
  assert.equal(f.count('wholesale_transfer_shipments'),1);
});
