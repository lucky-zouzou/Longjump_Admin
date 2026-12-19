// Shared by manual entry, editing, website leads and distributor applications.
// Compare only active records with the same name. Keep the original contact
// details and customer code intact, and never merge customers by phone alone.
function phoneKey(column) {
  const digits = `replace(replace(replace(replace(replace(${column},' ',''),'-',''),'(',''),')',''),'+','')`;
  return `CASE WHEN ${digits} LIKE '0%' THEN '62'||substr(${digits},2) ELSE ${digits} END`;
}

// Bind name and phone once per use, including the atomic write guard.
export const activeWholesaleIdentitySql = `active=1 AND lower(trim(name))=lower(trim(?))
  AND ${phoneKey('phone')}=(SELECT ${phoneKey('input_phone')} FROM (SELECT ? AS input_phone))`;

// Reject visually empty placeholders without changing the saved display format.
export const blankWholesalePhone = value => /^[\s0()+-]*$/.test(value ?? '');
