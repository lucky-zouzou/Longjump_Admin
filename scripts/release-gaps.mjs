import {operatingGaps} from '../lib/operating-finance-model.mjs';

// Only static categories and counts may enter deployment logs. Never export
// account/shop identifiers, order numbers, original messages or amounts.
export function releaseGaps(report,checks){
 const counts=basis=>Object.fromEntries(operatingGaps(report.rows,basis).map(g=>[g.key,g.shops.length]));
 const treasury={};
 for(const check of checks){
  const type=String(check.key).split(':')[1];
  const safe=['accounts','bank-account','withdrawal','transaction','balance','allocation'].includes(type)?type:'other';
  treasury[safe]=(treasury[safe]||0)+1;
 }
 return {from:report.from,to:report.to,estimate:counts('estimate'),actual:counts('actual'),
  readyToClose:report.rows.filter(r=>r.closingBasis?.ready===true).length,treasury};
}
