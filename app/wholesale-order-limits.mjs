// Keep a missing warehouse snapshot distinguishable from confirmed zero stock.
export function orderWarehouseLimit(product) {
  return product?.stockStatus === 'ready' && Number.isSafeInteger(product.available) && product.available >= 0
    ? product.available : null;
}

// One order line can draw from at most one offsite lot, never the buyer's own return.
export function orderOffsiteLimit(product, customerId) {
  const qty = customerId && customerId === product?.offsiteExcludedCustomerId
    ? product.offsiteAlternateAvailable : product?.offsiteAvailable;
  return Number.isSafeInteger(qty) && qty > 0 ? qty : 0;
}

export function orderStockLimit(product, customerId = '') {
  return (orderWarehouseLimit(product) ?? 0) + orderOffsiteLimit(product, customerId);
}
