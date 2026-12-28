import {returnProofKey,returnProofLine,invalidProofLine} from './wholesale-return-proof.mjs';
import {WholesaleError} from './wholesale.mjs';
import {isDispatchCoordinator} from './execution-access.mjs';

const fail=(message,status=409)=>{throw new WholesaleError(status,message);};
const stmt=(db,sql,...args)=>db.prepare(sql).bind(...args);
const rows=async(db,sql,...args)=>(await stmt(db,sql,...args).all()).results;
const field=value=>typeof value==='string'&&value.trim().length<=160?value.trim():'';
const lot=(db,id)=>stmt(db,'SELECT * FROM wholesale_offsite_balance WHERE return_id=?',id).first();
const accountable=(actor,order)=>actor.role==='管理员'||(actor.role==='供应链'&&(order.workflow_version!==2||actor.id===order.warehouse_user_id));

// A normal approved SKU can use both a held offsite lot and warehouse stock.
// Only the latter may be passed to allocateAverage or trigger a stock hold.
export async function reserveOffsite(db,actor,order,items,p,statements,now){
 const sources=p.transferSources===undefined?[]:p.transferSources,held=new Map();
 if(!Array.isArray(sources)||sources.length>items.length)fail('请选择有效的仓外退货批次',400);
 if(!sources.length)return held;
 if(order.workflow_version!==2||!['管理员','供应链'].includes(actor.role)||p.transferConfirmed!==true)
  fail('请在新版订单审批时核对并确认仓外直转货源',400);
 for(const row of sources){
  const item=items.find(i=>i.id===row?.itemId),qty=Number(row?.qty);
  if(!item||held.has(item.id)||!field(row.returnId)||!Number.isSafeInteger(qty)||qty<1||qty>item.qty)
   fail('直转数量超过订单数量或来源重复',400);
  const a=await lot(db,row.returnId);
  if(!a||a.sku!==item.sku||a.customer_id===order.customer_id||a.available<qty)
   fail('直转货源须为其他客户退回的同一 SKU，且可转余量充足');
  held.set(item.id,qty);
  // A DB trigger repeats the availability check under the write lock.
  statements.push(stmt(db,'INSERT INTO wholesale_transfer_reservations(item_id,return_id,qty,actor_id,created_at) VALUES(?,?,?,?,?)',
    item.id,a.return_id,qty,actor.id,now));
 }
 return held;
}

export function registerOffsite(db,actor,p,returnId,now){
 const location=field(p.location),custodian=field(p.custodian);
 if(!location||!custodian||p.checked!==true||p.resellable!==true||p.receivedConfirmed===true)
  fail('仓外退货须填写存放点、保管人并确认已验货可转发，不能同时确认入仓',400);
 return stmt(db,'INSERT INTO wholesale_offsite_returns(return_id,location,custodian,actor_id,created_at) VALUES(?,?,?,?,?)',
  returnId,location,custodian,actor.id,now);
}

// Preserve original cost/channel provenance. Each issue or real warehouse
// receipt consumes the next slice once, even when two orders ship concurrently.
function consume(a,qty,guard){
 let skip=a.shipped+a.received,left=qty;
 const source=[];
 for(const row of JSON.parse(a.allocations_json)){
  if(!['TikTok','Shopee'].includes(row.channel)||!Number.isSafeInteger(row.qty)||row.qty<=0)
   fail('仓外退货的原始渠道分配不完整');
  if(skip>=row.qty){skip-=row.qty;continue;}
  const n=Math.min(row.qty-skip,left);
  source.push({channel:row.channel,qty:n});
  left-=n;skip=0;if(!left)break;
 }
 if(left)fail('仓外退货的原始渠道分配不完整');
 guard.sql+=' AND EXISTS(SELECT 1 FROM wholesale_offsite_balance WHERE return_id=? AND shipped+received=?)';
 guard.args.push(a.return_id,a.shipped+a.received);
 return source;
}

export async function transferShipment(db,order,item,qty,shipmentId,day,guard){
 const x=await stmt(db,'SELECT * FROM wholesale_transfer_progress WHERE item_id=? AND order_id=?',item.id,order.id).first();
 if(!x||x.remaining<qty)fail('仓外直转数量超过本单已锁定的剩余数量');
 const a=await lot(db,x.return_id);
 if(!a||a.customer_id===order.customer_id||a.sku!==item.sku||day<a.business_date||a.available<0)
  fail('仓外退货来源已变化或交接日期早于退货日期');
 const source=consume(a,qty,guard);
 // qty and shipped_qty increase together: a provenance entry with zero net reservation.
 const statements=source.map(row=>stmt(db,`INSERT INTO wholesale_allocations(id,order_item_id,channel,qty,shipped_qty)
  VALUES(?,?,?,?,?) ON CONFLICT(order_item_id,channel) DO UPDATE SET
  qty=wholesale_allocations.qty+excluded.qty,shipped_qty=wholesale_allocations.shipped_qty+excluded.shipped_qty`,
  'whalloc_'+crypto.randomUUID(),item.id,row.channel,row.qty,row.qty));
 statements.push(stmt(db,`INSERT INTO wholesale_transfer_shipments(shipment_id,item_id,return_id,qty,allocations_json)
  VALUES(?,?,?,?,?)`,shipmentId,item.id,a.return_id,qty,JSON.stringify(source)));
 return {source,statements};
}

export async function receiveOffsite(db,actor,order,p,qty,day,guard,now){
 if(!accountable(actor,order))fail('仅本单仓库执行人可确认退货实收',403);
 const a=await lot(db,field(p.returnId)),warehouse=field(p.warehouse),proof=typeof p.proofRef==='string'&&p.proofRef.trim().length<=240?p.proofRef.trim():'';
 if(!a||a.order_id!==order.id||qty>a.available||day<a.business_date)
  fail('返仓数量超过可转余量或日期早于仓外退货');
 const key=returnProofKey(proof),line=returnProofLine(p.proofLine);
 if(!line)fail(invalidProofLine,400);
 if(!warehouse||warehouse==='仓外直转'||!key||p.receivedConfirmed!==true)
  fail('请核实余货已验收入仓，填写实际仓库和入库凭证',400);
 // Read legacy proof values without rewriting existing custody or stock history.
 const prior=await rows(db,'SELECT proof_key,proof_ref FROM wholesale_offsite_receipts WHERE return_id=? AND proof_line=?',a.return_id,line);
 if(prior.some(r=>(r.proof_key||returnProofKey(r.proof_ref))===key))fail('该批次的返仓凭证和行号已登记，请核对返仓记录。');
 const source=consume(a,qty,guard),id='whin_'+crypto.randomUUID();
 const statements=[stmt(db,`INSERT INTO wholesale_offsite_receipts(id,return_id,qty,allocations_json,warehouse,proof_ref,business_date,actor_id,created_at,proof_key,proof_line,original_proof_ref)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,id,a.return_id,qty,JSON.stringify(source),warehouse,line===1?proof:id,day,actor.id,now,key,line,proof)];
 // The physical mirror will reflect a Qianyi receipt. Never increment it locally.
 const external=(await db.prepare('SELECT stock_source FROM qianyi_settings WHERE id=1').first())?.stock_source==='qianyi';
 guard.sql+=" AND ((coalesce((SELECT stock_source FROM qianyi_settings WHERE id=1),'')='qianyi')=?)";
 guard.args.push(Number(external));
 if(!external)for(const row of source){
  guard.sql+=" AND EXISTS(SELECT 1 FROM inventory_balances WHERE site='印尼' AND channel=? AND sku=?)";
  guard.args.push(row.channel,a.sku);
  statements.push(stmt(db,"UPDATE inventory_balances SET qty=qty+?,updated_at=? WHERE site='印尼' AND channel=? AND sku=?",row.qty,now,row.channel,a.sku),
   stmt(db,`INSERT INTO inventory_movements(id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at)
    SELECT ?,'印尼',channel,sku,name,'仓外余货返仓',?,qty,'线下批发',?,?,?,? FROM inventory_balances WHERE site='印尼' AND channel=? AND sku=?`,
    'move_'+crypto.randomUUID(),row.qty,id,order.order_no+' · '+warehouse+' · '+proof,actor.id,now,row.channel,a.sku));
 }
 return statements;
}

export async function attachOffsite(db,actor,orders,scope,distribution){
 const canReview=['管理员','供应链','财务'].includes(actor.role)&&!distribution;
 const canExecute=canReview||isDispatchCoordinator(actor);
 const [lots,links,shipments,receipts]=await Promise.all([
  rows(db,`SELECT a.return_id returnId,a.order_id orderId,a.order_no orderNo,a.customer_id customerId,
   a.business_date date,a.sku,a.location,a.custodian,a.qty,a.reserved,a.shipped,a.available,a.received
   FROM wholesale_offsite_balance a JOIN wholesale_orders o ON o.id=a.order_id
   WHERE ${canReview?'1=1':scope.sql} ORDER BY a.business_date,a.return_id`,...(canReview?[]:scope.args)),
  rows(db,`SELECT x.order_id orderId,x.item_id itemId,x.sku,x.qty,x.shipped,x.remaining,x.return_id returnId,
   a.location,a.custodian,a.order_no orderNo,o.order_no destination FROM wholesale_transfer_progress x JOIN wholesale_orders o ON o.id=x.order_id
   JOIN wholesale_offsite_balance a ON a.return_id=x.return_id WHERE ${scope.sql}`,...scope.args),
  rows(db,`SELECT DISTINCT s.shipment_id id FROM wholesale_transfer_shipments s JOIN wholesale_shipments h ON h.id=s.shipment_id
   JOIN wholesale_orders o ON o.id=h.order_id WHERE ${scope.sql}`,...scope.args),
  rows(db,`SELECT d.return_id,d.warehouse,d.qty,d.business_date,COALESCE(d.original_proof_ref,d.proof_ref) proof_ref,d.proof_line FROM wholesale_offsite_receipts d
   JOIN wholesale_returns r ON r.id=d.return_id JOIN wholesale_orders o ON o.id=r.order_id WHERE ${scope.sql}`,...scope.args),
 ]);
 const byId=new Map(lots.map(l=>[l.returnId,l])),direct=new Set(shipments.map(s=>s.id));
 for(const o of orders){
  o.transfers=links.filter(l=>l.orderId===o.id).map(l=>canExecute?l:{itemId:l.itemId,sku:l.sku,qty:l.qty,shipped:l.shipped,remaining:l.remaining});
  for(const s of o.shipments)if(direct.has(s.id))s.transfer=true;
  for(const r of o.returns){
   const a=byId.get(r.id);
   if(a)r.offsite={...a,canReceive:accountable(actor,o),receipts:receipts.filter(d=>d.return_id===r.id)};
  }
 }
 if(canReview)for(const a of lots){
  a.destinations=links.filter(l=>l.returnId===a.returnId&&(l.remaining||l.shipped))
   .map(l=>({orderNo:l.destination,shipped:l.shipped,remaining:l.remaining}));
 }
 return canReview?lots:[];
}
