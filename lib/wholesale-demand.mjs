// Keep the signed shipment ledger intact. Only this derived signal feeds the forecast.
// Use the first shipment per order, even when its lines ship on different dates.
export function wholesaleDemand(daily, coverage, orders, outlierMultiple = 4) {
  const observedDays = coverage.filter(Boolean).length;
  const netQty = daily.reduce((total, qty) => total + qty, 0);
  if (!daily.some(Boolean) && !orders?.length) return null;
  const active = (orders ?? daily.map((qty, day) => ({day, qty})))
    .filter(order => order.qty > 0 && coverage[order.day]);
  const amounts = active.map(order => order.qty).sort((a,b) => a-b);
  const days = active.map(order => order.day).sort((a,b) => a-b);
  const spanDays = days.length ? days.at(-1) - days[0] : 0;
  // A trailing window can begin midway through a buying cycle. Include at least
  // one typical interval after the last event, bounded by the 56-day window.
  const uniqueDays = [...new Set(days)];
  const gaps = uniqueDays.slice(1).map((day,i)=>day-uniqueDays[i]).sort((a,b)=>a-b);
  const typicalGap = gaps[Math.floor((gaps.length-1)/2)] ?? 0;
  const exposure = Math.min(56, Math.max(28, observedDays, spanDays+typicalGap));
  const summary = {netQty, orders:active.length, spanDays, observedDays, exposure, daily:0, includedQty:0, cappedQty:0};
  if (netQty <= 0) return {...summary, status:'netReturn', reason:'批发净出库未超过零，不冲减线上需求'};
  if (spanDays < 7 || days.at(-1) < daily.length - 28) {
    const reason = active.length === 1 ? '批发首单，需核实复购'
      : spanDays < 7 ? '独立订单间隔不足 7 天，先观察复购' : '近 28 天未复购，暂不外推';
    return {...summary, status:'observe', reason};
  }
  // A single large repeat must not set its own cap. Excess returns from orders
  // outside the window also reduce the total, never the separate online signal.
  const limit = amounts[Math.floor((amounts.length-1)/2)] * Math.max(1, Number(outlierMultiple)||4);
  const cappedQty = amounts.reduce((sum,qty) => sum + Math.max(0,qty-limit), 0);
  const includedQty = Math.max(0, Math.min(netQty,amounts.reduce((sum,qty)=>sum+qty,0)) - cappedQty);
  return {...summary, status:'recurring', cappedQty, includedQty, daily:includedQty/exposure,
    reason:'按独立订单净量平摊，批发不叠加线上促销倍数'};
}
