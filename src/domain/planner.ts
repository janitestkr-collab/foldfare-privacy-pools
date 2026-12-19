import { BPS_DENOMINATOR as BPS, SWAP_BUFFER_BPS, UNIT, type PublicDataSnapshot, type RateObservation } from './constants.ts';
import { evaluateComparison } from './comparison.ts';
import { parseTokenUnits } from './decimal.ts';

export const MAX_BALANCE = 100_000n * UNIT;
export const day = (timestamp: string) => timestamp.slice(0, 10);
export const daysBetween = (a: string, b: string) =>
  (Date.parse(day(b)) - Date.parse(day(a))) / 86_400_000;

export function parseBalance(raw: string): bigint {
  const amount = parseTokenUnits(raw);
  if (amount < UNIT || amount > MAX_BALANCE) throw new RangeError('Use 1–100,000 ppUSDT.');
  return amount;
}

// UTC calendar dates, using the last available observation on each day.
export function entryRate(s: PublicDataSnapshot, date: string): RateObservation & { bounds?: readonly [string, string] } {
  const anchors = s.rateHistory ?? s.observations;
  const end = day(s.blockTimestamp);
  const byDay = new Map(anchors.map(o => [day(o.timestamp), o]));
  byDay.set(end, { ...anchors[0]!, id: -1, timestamp: s.blockTimestamp, shortDate: end,
    blockNumber: s.blockNumber, exchangeRate: s.currentExchangeRate });
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || date > end || !Number.isFinite(Date.parse(date)) ||
      day(new Date(date).toISOString()) !== date) throw new RangeError('Choose a valid entry date.');
  const direct = byDay.get(date);
  if (direct) return direct;
  const dates = [...byDay.keys()].sort();
  const i = dates.findIndex(d => d > date);
  if (i < 1) throw new RangeError('No rate history for this date.');
  const a = byDay.get(dates[i-1]!)!;
  const b = byDay.get(dates[i]!)!;
  const span = BigInt(daysBetween(a.timestamp, b.timestamp));
  const elapsed = BigInt(daysBetween(a.timestamp, date));
  return { ...a, bounds: [day(a.timestamp), day(b.timestamp)], id: -2, shortDate: date, timestamp: date, blockNumber: 0n,
    exchangeRate: (a.exchangeRate * (span - elapsed) + b.exchangeRate * elapsed) / span };
}

export interface Overrides {
  relayFeeShares?: bigint;
  entryCostUsdt?: bigint;
}

export function planExit(s: PublicDataSnapshot, entry: RateObservation, shares: bigint, gasUsdt: bigint,
  { relayFeeShares, entryCostUsdt }: Overrides = {}) {
  // Same flat relay assumption for every row, including the selected balance.
  const fee = relayFeeShares ?? (s.quotes[10].relayFeeShares > s.quotes[100].relayFeeShares
    ? s.quotes[10].relayFeeShares : s.quotes[100].relayFeeShares);
  const rate = s.currentExchangeRate;
  const scale = UNIT * BPS;
  const fixed = (fee * rate + gasUsdt * UNIT) * BPS;
  // A supplied total stays fixed across balances and never reduces the exit payout.
  const principal = fixed + (entryCostUsdt ?? 0n) * scale;
  const slope = (rate - (entryCostUsdt === undefined ? entry.exchangeRate : 0n)) * BPS - rate * SWAP_BUFFER_BPS;
  const threshold = slope > 0n ? (principal + slope - 1n) / slope : null;
  const gross = shares * rate;
  const costs = fixed + gross * SWAP_BUFFER_BPS;
  const spread = shares * slope - principal;
  // Round losses away from zero so a sub-atom shortfall never reads as covered.
  const delta = spread < 0n ? -((-spread + scale - 1n) / scale) : spread / scale;
  const comparison = evaluateComparison({
    quantityShares: shares, referenceRate: entry.exchangeRate, entryCostUsdt,
    grossWithdrawUsdt: gross / UNIT, quoteUnderlyingNeeded: gross / UNIT,
    relayFeeShares: fee, maxRelayFeeShares: s.maxRelayFeeShares,
    afterRelayUsdt: (shares - fee) * rate / UNIT,
    afterBufferUsdt: (gross * BPS - costs) / scale,
    modeledDeltaUsdt: delta, mode: 'scenario',
  });
  return { comparison, threshold, gasUsdt, headroomUsdt: delta,
    dragBps: (costs * BPS + gross * BPS / 2n) / (gross * BPS) };
}
