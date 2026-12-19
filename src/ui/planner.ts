import { MIN_DEPOSIT_PPUSDT, UNIT, type PublicDataSnapshot, type RateObservation } from '../domain/constants.ts';
import { formatDisplayUnits as display, formatTrimmedExactUnits as exact, parseTokenUnits } from '../domain/decimal.ts';
import { day, daysBetween, entryRate, MAX_BALANCE, parseBalance, planExit } from '../domain/planner.ts';

const byId = (id: string) => document.getElementById(id)!;
export const balance = byId('balance') as HTMLInputElement;
export const entry = byId('entry') as HTMLInputElement;
export const gas = byId('gas') as HTMLInputElement;

export interface Inputs {
  shareAmount: string;
  entryDate: string;
  extraGas: string;
}

export function getPlan(s: PublicDataSnapshot, inputs: Inputs, sample: RateObservation) {
  const shares = parseBalance(inputs.shareAmount);
  const observation = inputs.entryDate === day(sample.timestamp) ? sample : entryRate(s, inputs.entryDate);
  const gasUsdt = parseTokenUnits(inputs.extraGas);
  if (gasUsdt > 100_000n * UNIT) throw new RangeError();
  return { observation, shares, ...planExit(s, observation, shares, gasUsdt) };
}

export function renderPlanner(s: PublicDataSnapshot, inputs: Inputs, sample: RateObservation, held: boolean) {
  if (balance.value !== inputs.shareAmount) balance.value = inputs.shareAmount;
  entry.min = s.observations.map(o => day(o.timestamp)).sort()[0]!;
  entry.max = day(s.blockTimestamp);
  if (entry.value !== inputs.entryDate) entry.value = inputs.entryDate;
  if (gas.value !== inputs.extraGas) gas.value = inputs.extraGas;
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
    error.textContent = `Use 1–100000 shares, 0–100000 extra gas (up to 18 decimals) and a date from ${entry.min} to ${entry.max}.`;
    return null;
  }
  const { observation, shares, threshold, comparison, dragBps, gasUsdt } = plan;
  if (held || !comparison.ok) return plan;
  results.hidden = false;
  const days = daysBetween(observation.timestamp, s.blockTimestamp);
  const basis = observation.id === -2 ? 'Interpolated rate' : 'Observed rate';
  byId('basis').textContent = `${days} days to ${entry.max} · ${basis} ${display(observation.exchangeRate, 18, 6)}` +
    (shares < MIN_DEPOSIT_PPUSDT ? ' · Below 10-share new deposit minimum.' : '');
  const target = byId('threshold') as HTMLButtonElement;
  target.textContent = threshold === null ? 'No crossing at this rate' : exact(threshold);
  target.disabled = threshold === null || threshold < UNIT || threshold > MAX_BALANCE;
  target.title = target.disabled ? '' : 'Try the exact break-even balance';
  const bar = byId('coverage') as HTMLProgressElement;
  bar.value = threshold === null ? 0 : threshold === 0n ? 10000 : Number(shares * 10000n / threshold);
  byId('payout').textContent = comparison.afterBufferUsdt < 0n ? 'Costs exceed proceeds' : display(comparison.afterBufferUsdt) + ' USDT';
  byId('drag').textContent = display(dragBps, 2, 2) + '%';
  for (const q of [10n*UNIT, 50n*UNIT, 100n*UNIT, 500n*UNIT, shares]) {
    const result = planExit(s, observation, q, gasUsdt).comparison;
    if (!result.ok) continue;
    const tr = document.createElement('tr');
    const custom = rows.childElementCount === 4;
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
