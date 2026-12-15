// A selection pins the version the salesperson saw, even across catalog refreshes.
export function canQuote(product, date) {
  const price = product?.price;
  return price?.status === 'published' && Number.isSafeInteger(price.version) && price.version > 0 &&
    Number.isSafeInteger(price.standardPrice) && price.standardPrice > 0 &&
    (price.longTerm || Boolean(price.validUntil && price.validUntil >= date));
}

export function changeQuoteSelection(selected, products, checked, date) {
  const next = new Map(selected);
  for (const p of products) {
    if (!checked) next.delete(p.sku);
    else if (!next.has(p.sku) && canQuote(p, date)) next.set(p.sku, p.price.version);
  }
  return next;
}

// Keep only fields suitable for a customer. The photo ID is used only to fetch the bytes.
export function selectedQuote(snapshot, selected, actorId) {
  if (!selected.size || snapshot?.actorId !== actorId || !actorId ||
      !Array.isArray(snapshot.products) || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.date))
    throw new Error('quote_unavailable');
  const latest = new Map(snapshot.products.map(row => [row.sku, row]));
  const rows = [], changed = [];
  for (const [sku, version] of selected) {
    const row = latest.get(sku);
    if (!row || row.version !== version || !Number.isSafeInteger(row.standardPrice) || row.standardPrice < 1 || row.standardPrice > 1e12 ||
        (row.validUntil !== null && !(row.validUntil >= snapshot.date))) {
      changed.push(sku);
      continue;
    }
    rows.push({sku, name:row.name, standardPrice:row.standardPrice, validUntil:row.validUntil, photoId:row.photoId});
  }
  return {rows:changed.length ? [] : rows, changed};
}

export async function withQuotePhotos(rows, load, progress, signal) {
  // Up to three original files decoded at once. Keep the selection order, not response order.
  const result = new Array(rows.length);
  let index = 0, completed = 0;
  async function worker() {
    while (index < rows.length) {
      signal?.throwIfAborted();
      const i = index++;
      const {photoId, ...product} = rows[i];
      const photo = photoId ? await load(photoId, product.sku) : null;
      signal?.throwIfAborted();
      result[i] = {...product, photo};
      progress(++completed);
    }
  }
  await Promise.all(Array.from({length:Math.min(3, rows.length)}, worker));
  return result;
}
