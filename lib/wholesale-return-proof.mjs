// Keep the original reference for display and audit. Match full-width characters,
// case, embedded whitespace and invisible paste artifacts, preserving separators.
export function returnProofKey(reference) {
  return String(reference??'').normalize('NFKC').replace(/[\s\p{Cf}]/gu,'').replace(/[‐‑‒–—−]/g,'-').toUpperCase();
}

export function returnProofLine(value) {
  if(value===undefined||value===null)return 1;
  if(!['number','string'].includes(typeof value))return null;
  const text=String(value).normalize('NFKC').trim();
  if(!text)return 1;
  const line=Number(text);
  return /^\d+$/.test(text)&&Number.isSafeInteger(line)&&line>=1&&line<=1_000_000_000?line:null;
}

export const invalidProofLine='凭证行号须为 1 至 1000000000 的整数，单行可留空。';
export const invalidProofRef='请填写有效退货凭证号，最多 240 个字符。';

const recordedKey=row=>row.proof_key||returnProofKey(row.proof_ref);

// Inspect only the rows already visible in this order. Flag every row in a
// collision: neither its position nor its date proves which record is correct.
export function duplicateReturnRows(returns) {
  const first=new Map(),suspects=new Set();
  for(const row of returns){
    const key=recordedKey(row),line=returnProofLine(row.proof_line);
    if(!row.order_item_id||!key||!line)continue;
    const group=JSON.stringify([row.order_item_id,key,line]);
    if(first.has(group))suspects.add(first.get(group)).add(row);
    else first.set(group,row);
  }
  return suspects;
}

// The amount, date and destination are intentionally NOT part of the identity.
export function returnProofConflict(returns,{itemId,proofRef,proofLine,qty}) {
  const key=returnProofKey(proofRef),line=returnProofLine(proofLine);
  if(!key||!line||!itemId)return '';
  const existing=returns.find(r=>r.order_item_id===itemId&&returnProofLine(r.proof_line)===line&&recordedKey(r)===key);
  if(!existing)return '';
  return Number(qty)===Number(existing.qty)
    ?'该原单明细的凭证号和行号已登记退货，请查看退货记录，勿重复提交。'
    :'该原单明细的凭证号和行号已登记其他数量，请核对退货记录，本次未入账。';
}
