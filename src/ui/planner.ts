import { MIN_DEPOSIT_PPUSDT, UNIT, type PublicDataSnapshot, type RateObservation } from '../domain/constants.ts';
import { formatExactUnits, formatDisplayUnits as display, formatTrimmedExactUnits as exact, parseTokenUnits } from '../domain/decimal.ts';
import { day, daysBetween, entryRate, MAX_BALANCE, parseBalance, planExit } from '../domain/planner.ts';

const byId = (id: string) => document.getElementById(id)!;
export const balance = byId('balance') as HTMLInputElement;
export const entry = byId('entry') as HTMLInputElement;
export const gas = byId('gas') as HTMLInputElement;

export const relayFee = byId('relay-fee') as HTMLInputElement;
export const entryCost = byId('entry-cost') as HTMLInputElement;

export interface Inputs {
  customFee: string;
  actualCost: string;
  shareAmount: string;
  entryDate: string;
  extraGas: string;
}

export function getPlan(s: PublicDataSnapshot, inputs: Inputs, sample: RateObservation) {
  const shares = parseBalance(inputs.shareAmount);
  const observation = inputs.entryDate === day(sample.timestamp) ? sample : entryRate(s, inputs.entryDate);
  const gasUsdt = parseTokenUnits(inputs.extraGas);
  if (gasUsdt > 100_000n * UNIT) throw new RangeError();
  const overrides = {
    relayFeeShares: inputs.customFee.trim() ? parseTokenUnits(inputs.customFee) : undefined,
    entryCostUsdt: inputs.actualCost.trim() ? parseTokenUnits(inputs.actualCost) : undefined,
  };
  return { observation, shares, overrides, ...planExit(s, observation, shares, gasUsdt, overrides) };
}

export function renderPlanner(s: PublicDataSnapshot, inputs: Inputs, sample: RateObservation, held: boolean) {
  if (balance.value !== inputs.shareAmount) balance.value = inputs.shareAmount;
  entry.min = s.observations.map(o => day(o.timestamp)).sort()[0]!;
  entry.max = day(s.blockTimestamp);
  if (entry.value !== inputs.entryDate) entry.value = inputs.entryDate;
  if (gas.value !== inputs.extraGas) gas.value = inputs.extraGas;
  if (relayFee.value !== inputs.customFee) relayFee.value = inputs.customFee;
  if (entryCost.value !== inputs.actualCost) entryCost.value = inputs.actualCost;
  for (const preset of document.querySelectorAll<HTMLButtonElement>('[data-preset]')) {
    preset.setAttribute('aria-pressed', String(inputs.shareAmount === preset.dataset.preset));
  }
  const error = byId('plan-error');
  const results = byId('plan-results');
  const rows = byId('amount-rows');
  rows.replaceChildren();
  error.textContent = '';
  results.hidden = true;
  let plan;
  try {
    plan = getPlan(s, inputs, sample);
  } catch {
    error.textContent = `Use 1–100000 shares, 0–100000 extra gas, unsigned costs (up to 18 decimals) and a date from ${entry.min} to ${entry.max}.`;
    return null;
  }
  const { observation, shares, threshold, comparison, dragBps, gasUsdt, overrides, headroomUsdt } = plan;
  if (!comparison.ok) error.textContent = comparison.message;
  if (held || !comparison.ok) return plan;
  results.hidden = false;
  const days = daysBetween(observation.timestamp, s.blockTimestamp);
  const dates = 'bounds' in observation && Array.isArray(observation.bounds)
    ? observation.bounds.map(d => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })).join(' – ') : '';
  const basis = dates ? 'Interpolated rate (' + dates + ')' : 'Observed rate';
  byId('basis').textContent = `${days} days to ${entry.max} · ${basis} ${display(observation.exchangeRate, 18, 6)}` +
    (overrides.entryCostUsdt !== undefined ? ' · Rate replaced by fixed entry total ' + exact(overrides.entryCostUsdt) + ' USDT' : '') +
    (overrides.relayFeeShares !== undefined ? ' · Custom relay ' + exact(overrides.relayFeeShares) + ' ppUSDT' : '') +
    (shares < MIN_DEPOSIT_PPUSDT ? ' · Below 10-share new deposit minimum.' : '');
  const target = byId('threshold') as HTMLButtonElement;
  target.textContent = threshold === null ? 'No crossing at this rate' : display(threshold);
  byId('precision').hidden = threshold === null;
  byId('exact-threshold').textContent = threshold === null ? '' : formatExactUnits(threshold) + ' ppUSDT';
  const margin = byId('headroom');
  margin.dataset.verdict = comparison.verdict;
  const signed = comparison.deltaDisplay.minimalUnitNote ? comparison.deltaDisplay.displayText :
    (headroomUsdt > 0n ? '+' : '') + display(headroomUsdt);
  margin.textContent = signed + (headroomUsdt < 0n ? ' USDT short' : ' USDT max extra gas');
  target.disabled = threshold === null || threshold < UNIT || threshold > MAX_BALANCE;
  target.title = target.disabled ? '' : 'Try the exact break-even balance';
  const bar = byId('coverage') as HTMLProgressElement;
  bar.parentElement!.classList.toggle('no-target', threshold === null);
  bar.value = threshold === null ? 0 : threshold === 0n ? 10000 : Number(shares * 10000n / threshold);
  byId('payout').textContent = comparison.afterBufferUsdt < 0n ? 'Costs exceed proceeds' : display(comparison.afterBufferUsdt) + ' USDT';
  byId('drag').textContent = display(dragBps, 2, 2) + '%';
  const quoteRows = byId('quote-rows');
  const detail = byId('quote-detail');
  quoteRows.replaceChildren();
  detail.replaceChildren();
  byId('quote-source').textContent = `${s.source === 'replay' ? 'Replay' : 'Snapshot'} · block ${s.blockNumber} · ${s.blockTimestamp}. Both estimates include the 0.30% buffer, before extra gas. SDK uses each public relay estimate.`;
  for (const size of [10, 100] as const) {
    const quote = s.quotes[size];
    const model = planExit(s, observation, quote.shares, 0n, overrides).comparison;
    const tr = document.createElement('tr');
    if (shares === quote.shares) tr.setAttribute('aria-current', 'true');
    for (const value of [String(size), display(quote.relayFeeShares), display(quote.afterBufferUsdt),
      model.ok ? display(model.afterBufferUsdt) : 'N/A']) {
      const td = document.createElement('td');
      td.textContent = value;
      tr.append(td);
    }
    quoteRows.append(tr);
    const line = document.createElement('p');
    line.textContent = `${size} ppUSDT · gross ${exact(quote.grossWithdrawUsdt)} USDT · relay ${exact(quote.relayFeeShares)} ppUSDT · SDK on ${exact(quote.netShares)} shares = ${exact(quote.afterBufferUsdt)} USDT · model ${model.ok ? exact(model.afterBufferUsdt) + ' USDT' : 'unavailable'}`;
    detail.append(line);
  }
  for (const [index, q] of [10n*UNIT, 50n*UNIT, 100n*UNIT, 500n*UNIT, shares].entries()) {
    const result = planExit(s, observation, q, gasUsdt, overrides).comparison;
    if (!result.ok) continue;
    const tr = document.createElement('tr');
    const custom = index === 4;
    const label = custom ? 'Custom · ' + exact(q) : exact(q);
    const delta = result.deltaDisplay.minimalUnitNote ? result.deltaDisplay.displayText :
      (result.deltaUsdt > 0n ? '+' : '') + display(result.deltaUsdt);
    for (const text of [label, result.afterBufferUsdt < 0n ? 'Costs exceed proceeds' : display(result.afterBufferUsdt), delta]) {
      const td = document.createElement('td');
      td.textContent = text;
      tr.append(td);
    }
    tr.dataset.verdict = result.verdict;
    rows.append(tr);
  }
  return plan;
}
