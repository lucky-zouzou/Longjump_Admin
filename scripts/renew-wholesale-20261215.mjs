// One release only. Reissue unchanged terms from the last published version.
// No new cost attestation, no catalog decisions, no edits to historical orders.
import {existsSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import {openDatabase} from '../server/storage.mjs';
import {quoteCostBasis,quoteCostSources} from '../lib/wholesale-catalog.mjs';
import {indonesiaDate} from '../lib/wholesale.mjs';

const sourceDate='2026-12-06';
const actor='system:wholesale-renew:20261215', name='系统 · 原价续期';
const keep=['purchase_minor','freight_minor','tax_minor','inbound_minor','standard_markup_bp',
 'minimum_markup_bp','rounding','standard_price','minimum_price','cost_reference','cost_basis_json'];
const candidates=`SELECT p.*, (SELECT c.listed FROM wholesale_catalog_scope c WHERE c.sku=p.sku ORDER BY version DESC LIMIT 1) listed
 FROM wholesale_prices p JOIN sku_settings s ON s.sku=p.sku
 WHERE p.valid_until=? AND p.status='published'
 AND p.version=(SELECT MAX(q.version) FROM wholesale_prices q WHERE q.sku=p.sku)
 ORDER BY p.sku`;

export async function renewExpiredPrices(db,{today,until,release,expected,apply=false}){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(until)||new Date(until).toISOString().slice(0,10)!==until||
    today<=sourceDate||today>until||!Number.isSafeInteger(expected)||expected<1||!/^[0-9a-f]{40}$/.test(release))
  throw Error('Invalid renewal parameters');
 const sql=db.sqlite;
 sql.exec(apply?'BEGIN IMMEDIATE':'BEGIN');
 try{
  const prior=sql.prepare('SELECT COUNT(*) n FROM wholesale_prices WHERE actor_id=?').get(actor).n;
  const rows=sql.prepare(candidates).all(sourceDate);
  const eligible=rows.filter(p=>p.listed!==0);
  const summary={sourceDate,until,expected,prior,excluded:rows.length-eligible.length,candidates:eligible.length,renewed:0};
  if(prior){
   if(eligible.length||prior+summary.excluded!==expected||
      sql.prepare('SELECT COUNT(*) n FROM wholesale_prices WHERE actor_id=? AND valid_until=?').get(actor,until).n!==prior)
    throw Error('Renewal batch changed after first run');
   sql.exec('ROLLBACK');
   return summary;
  }
  if(rows.length!==expected)throw Error('Unexpected expired quote count: '+rows.length);
  const sources=await quoteCostSources(db);
  const bases=eligible.map(p=>quoteCostBasis(sources,p.sku));
  summary.costBasisChanged=eligible.filter((p,i)=>JSON.stringify(JSON.parse(p.cost_basis_json||'{}'))!==JSON.stringify(bases[i])).length;
  summary.noReferenceCost=bases.filter(b=>b.referenceUnitIdr==null).length;
  summary.standardBelowReference=eligible.filter((p,i)=>bases[i].referenceUnitIdr!=null&&p.standard_price<bases[i].referenceUnitIdr).length;
  if(!apply){sql.exec('ROLLBACK');return summary;}

  const append=sql.prepare(`INSERT INTO wholesale_prices(id,sku,version,status,${keep.join(',')},valid_until,reason,actor_id,actor_name,created_at)
   SELECT ?,sku,version+1,status,${keep.join(',')},?,?,?,?,? FROM wholesale_prices WHERE id=?`);
  const operation=sql.prepare(`INSERT INTO wholesale_operations(id,order_id,action,actor_id,request_json,guard,created_at)
   VALUES (?,?,'priceRenew',?,?,1,?)`);
  const log=sql.prepare(`INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at)
   VALUES (?,'priceRenew','印尼线下批发',?,?,?,?,?)`);
  const now=new Date().toISOString();
  const reason='按原价续期，沿用 '+sourceDate+' 到期版本的价格及原成本依据，未重新核定成本';
  for(const p of eligible){
   const id='whprice_'+crypto.randomUUID(), operationId='renew_'+crypto.randomUUID();
   const detail=JSON.stringify({operationId,release,sku:p.sku,previousId:p.id,previousVersion:p.version,sourceDate,until});
   if(append.run(id,until,reason,actor,name,now,p.id).changes!==1)throw Error('Missing source quote');
   operation.run(operationId,id,actor,detail,now);
   log.run('audit_'+crypto.randomUUID(),id,detail,actor,name,now);
  }
  const verified=sql.prepare(`SELECT COUNT(*) n FROM wholesale_prices n
   JOIN wholesale_prices p ON p.sku=n.sku AND p.version=n.version-1
   JOIN wholesale_operations o ON o.order_id=n.id AND o.actor_id=n.actor_id AND o.action='priceRenew'
   JOIN audit_logs l ON l.entity_id=n.id AND l.actor_id=n.actor_id AND l.action=o.action
   WHERE n.actor_id=? AND n.valid_until=? AND n.status='published' AND p.valid_until=?
    AND ${keep.map(k=>'n.'+k+' IS p.'+k).join(' AND ')}`).get(actor,until,sourceDate).n;
  if(verified!==eligible.length||sql.prepare(candidates).all(sourceDate).some(p=>p.listed!==0))
   throw Error('Renewal verification failed');
  summary.renewed=verified;
  sql.exec('COMMIT');
  return summary;
 }catch(error){sql.exec('ROLLBACK');throw error;}
}

if(import.meta.main){
 const [mode,release,attempt]=process.argv.slice(2);
 const today=indonesiaDate(), until='2027-01-14';
 if(!['--preview','--apply'].includes(mode)||!/^[0-9a-f]{40}$/.test(release)||!/^\d+$/.test(attempt)||
    process.env.LOONGJUMP_RELEASE!==release||process.env.LOONGJUMP_DATA_DIR!=='/data'||
    !['2026-12-15','2026-12-16'].includes(today))throw Error('Wrong release or renewal window');
 const file=resolve('/data','business.sqlite');
 const backup=resolve('/backups','pre-'+release+'-'+attempt+'.tar');
 if(!existsSync(file)||!statSync(backup).size)throw Error('Missing current database or release backup');
 const db=openDatabase(file,{migrations:false});
 try{
  const summary=await renewExpiredPrices(db,{today,until,release,expected:197,apply:mode==='--apply'});
  console.log(JSON.stringify({mode,release,...summary}));
 }finally{db.sqlite.close();}
}
