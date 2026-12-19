// Single authorized correction of fixed IDR prices captured by release #109.
// Never infer a CNY base, extend validity or refresh an order's locked price.
import {statSync} from 'node:fs';
import {openDatabase} from '../server/storage.mjs';
import {assertWritable} from '../lib/atomic.mjs';
import {currentPriceSql,jakartaDay} from '../lib/wholesale-fx.mjs';
import {readWholesaleQuote} from '../lib/wholesale.mjs';
import {readCatalog} from '../lib/wholesale-catalog.mjs';
import {withReadSnapshot} from './sqlite-read-snapshot.mjs';

const snapshot='2026-12-19T08:59:39.916Z';
const actor='system:wholesale-idr-round:20261219';
const terms=['status','purchase_minor','freight_minor','tax_minor','inbound_minor','standard_markup_bp',
 'minimum_markup_bp','valid_until','cost_reference','cost_basis_json'];
const selected=`SELECT p.*, f.price_id AS linked,
 (SELECT MAX(v.version) FROM wholesale_prices v WHERE v.sku=p.sku) AS latest
 FROM sku_settings s JOIN wholesale_prices p ON p.sku=s.sku AND p.version=(
  SELECT MAX(v.version) FROM wholesale_prices v WHERE v.sku=s.sku AND v.created_at<=? AND v.actor_id<>?)
 LEFT JOIN wholesale_price_fx f ON f.price_id=p.id
 WHERE p.status='published' AND p.valid_until>=? ORDER BY p.sku`;

function hundred(amount){
 if(!Number.isSafeInteger(amount)||amount<50||amount>1e12)throw Error('IDR price outside safe rounding range');
 return Math.floor((amount+50)/100)*100;
}

export async function roundLegacyPrices(db,{release,expected,today=jakartaDay(),apply=false}){
 if(!/^[0-9a-f]{40}$/.test(release)||!Number.isSafeInteger(expected)||expected<1||
    !['2026-12-19','2026-12-20'].includes(today))throw Error('Invalid one-time release parameters');
 const sql=db.sqlite;
 sql.exec(apply?'BEGIN IMMEDIATE':'BEGIN');
 try{
  await assertWritable(db);
  const rows=sql.prepare(selected).all(snapshot,actor,snapshot.slice(0,10));
  if(rows.length!==expected)throw Error('Unexpected original price count: '+rows.length);
  const eligible=rows.filter(p=>p.latest===p.version&&!p.linked&&p.valid_until>=today);
  const changes=eligible.map(p=>({p,standard:hundred(p.standard_price),minimum:hundred(p.minimum_price)}))
   .filter(({p,standard,minimum})=>standard!==p.standard_price||minimum!==p.minimum_price);
  const totals={snapshot,original:rows.length,excluded:rows.length-eligible.length,
   alreadyRounded:eligible.length-changes.length,toRound:changes.length,changed:0,
   standardChanges:changes.filter(r=>r.standard!==r.p.standard_price).length,
   minimumChanges:changes.filter(r=>r.minimum!==r.p.minimum_price).length};
  if(!apply){sql.exec('ROLLBACK');return totals;}

  const append=sql.prepare(`INSERT INTO wholesale_prices(id,sku,version,${terms.join(',')},rounding,
   standard_price,minimum_price,reason,actor_id,actor_name,created_at)
   SELECT ?,sku,version+1,${terms.join(',')},100,?,?,?,?,'系统 · 印尼盾百位取整',?
   FROM wholesale_prices WHERE id=?`);
  const operation=sql.prepare(`INSERT INTO wholesale_operations(id,order_id,action,actor_id,request_json,guard,created_at)
   VALUES (?,?,'priceRoundIdr',?,?,1,?)`);
  const audit=sql.prepare(`INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at)
   VALUES (?,'priceRoundIdr','印尼线下批发',?,?,?,'系统 · 印尼盾百位取整',?)`);
  const now=new Date().toISOString();
  for(const {p,standard,minimum} of changes){
   const id='whprice_'+crypto.randomUUID(),op='round_'+p.id;
   const detail=JSON.stringify({release,snapshot,sku:p.sku,previousId:p.id,previousVersion:p.version,
    previousStandard:p.standard_price,previousMinimum:p.minimum_price,standard,minimum});
   const reason='固定印尼盾标准价、最低价分别四舍五入至百位，保留原核价依据和有效期';
   if(append.run(id,standard,minimum,reason,actor,now,p.id).changes!==1)throw Error('Price version missing');
   operation.run(op,id,actor,detail,now);
   audit.run('audit_'+crypto.randomUUID(),id,detail,actor,now);
   totals.changed++;
  }
  const verified=sql.prepare(`SELECT COUNT(*) AS n FROM wholesale_prices n
   JOIN wholesale_prices p ON p.sku=n.sku AND p.version+1=n.version
   JOIN wholesale_operations o ON o.order_id=n.id AND o.action='priceRoundIdr' AND o.actor_id=n.actor_id
   JOIN audit_logs a ON a.entity_id=n.id AND a.action=o.action AND a.actor_id=n.actor_id
   WHERE n.actor_id=? AND n.created_at=? AND n.rounding=100
   AND n.standard_price=CAST((p.standard_price+50)/100 AS INTEGER)*100
   AND n.minimum_price=CAST((p.minimum_price+50)/100 AS INTEGER)*100
   AND NOT EXISTS(SELECT 1 FROM wholesale_price_fx f WHERE f.price_id=n.id)
   AND ${terms.map(k=>'n.'+k+' IS p.'+k).join(' AND ')}`).get(actor,now).n;
  if(changes.length&&verified!==changes.length)throw Error('Price version verification failed');
  const stats=sql.prepare(`SELECT COUNT(*) AS published,COUNT(f.price_id) AS automatic,
   COUNT(CASE WHEN p.standard_price%100<>0 OR p.minimum_price%100<>0 THEN 1 END) AS unrounded
   ${currentPriceSql} LEFT JOIN wholesale_price_fx f ON f.price_id=p.id
   WHERE p.status='published' AND p.valid_until>=?`).get(today);
  sql.exec('COMMIT');
  return {...totals,...stats};
 }catch(error){sql.exec('ROLLBACK');throw error;}
}

// Exercise both sales read paths on the deployed application. Only report counts.
export async function verifySales(db){
 const sales=db.sqlite.prepare("SELECT id,name,role,site FROM users WHERE active=1 AND site='印尼' AND role='销售' ORDER BY id LIMIT 1").get();
 if(!sales)throw Error('Missing Indonesian sales role for verification');
 const catalog=await readCatalog(db,sales);
 const quotes=await readWholesaleQuote(db,sales);
 const exported=new Map(quotes.products.map(p=>[p.sku,p]));
 const active=catalog.products.filter(p=>p.price.status==='published');
 const mismatch=active.filter(p=>exported.get(p.sku)?.version!==p.price.version||
    exported.get(p.sku)?.standardPrice!==p.price.standardPrice).length;
 const unrounded=active.filter(p=>p.price.standardPrice%100||p.price.minimumPrice%100).length;
 const examples=active.filter(p=>['1175-001','1175-002','1176B-001','1176B-002'].includes(p.sku));
 const sampleMatches=examples.filter(({sku,price})=>sku.startsWith('1175-')?
    price.standardPrice===151100&&price.minimumPrice===145000:
    price.standardPrice===229700&&price.minimumPrice===220500).length;
 return {catalog:active.length,exported:exported.size,mismatch,unrounded,samples:examples.length,sampleMatches};
}

if(import.meta.main){
 const [mode,release,attempt]=process.argv.slice(2);
 if(!['--preview','--apply'].includes(mode)||!/^[0-9a-f]{40}$/.test(release)||!/^[1-9][0-9]*$/.test(attempt)||
   process.env.LOONGJUMP_RELEASE!==release||process.env.LOONGJUMP_DATA_DIR!=='/data')throw Error('Wrong release');
 const file='/data/business.sqlite',backup='/backups/pre-'+release+'-'+attempt+'.tar';
 if(!statSync(file).size||!statSync(backup).size)throw Error('Current database or pre-release backup missing');
 const db=openDatabase(file,{migrations:false});
 try{
  const summary=await roundLegacyPrices(db,{release,expected:312,apply:mode==='--apply'});
  const sales=await withReadSnapshot(db.sqlite,()=>verifySales(db));
  console.log(JSON.stringify({idrRounding:mode,release,...summary,sales}));
  if(sales.mismatch||sales.catalog!==sales.exported)throw Error('Catalog and customer quote do not match');
 }finally{db.sqlite.close();}
}
