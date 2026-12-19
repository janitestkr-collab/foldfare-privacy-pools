import {
  BPS_DENOMINATOR,
  SWAP_BUFFER_BPS,
  UNIT,
  type QuantityQuoteSnapshot,
  type RateObservation,
} from './constants.ts';
import { formatDeltaForVerdict, type SignedDeltaDisplay } from './decimal.ts';

export type ComparisonVerdict = 'Covered' | 'Break-even' | 'Short';
export type ComparisonMode = 'replay' | 'live' | 'scenario';

export interface ComparisonInputs {
  readonly quantityShares: bigint;
  readonly referenceRate: bigint;
  readonly entryCostUsdt?: bigint;
  readonly grossWithdrawUsdt: bigint;
  readonly quoteUnderlyingNeeded: bigint;
  readonly relayFeeShares: bigint;
  readonly maxRelayFeeShares?: bigint;
  readonly afterRelayUsdt: bigint;
  readonly afterBufferUsdt: bigint;
  /** Signed model spread, rounded only after comparing unrounded amounts. */
  readonly modeledDeltaUsdt?: bigint;
  readonly mode: ComparisonMode;
  readonly hasMixedManualInput?: boolean;
}

export interface ComparisonComputation {
  readonly ok: true;
  readonly mode: ComparisonMode;
  readonly actionable: boolean;
  readonly quantityShares: bigint;
  readonly referenceValueUsdt: bigint; // V0
  readonly grossWithdrawUsdt: bigint; // G
  readonly quoteUnderlyingNeeded: bigint;
  readonly quoteVsWithdrawDiffAtomic: bigint;
  readonly gainBeforeFeeUsdt: bigint; // G - V0
  readonly relayFeeShares: bigint; // F
  readonly afterRelayUsdt: bigint; // A
  readonly gainAfterFeeUsdt: bigint; // A - V0
  readonly bufferShares: bigint; // H = floor(Q * 30 / 10000)
  readonly netShares: bigint; // N = Q - F - H
  readonly afterBufferUsdt: bigint; // W
  readonly deltaUsdt: bigint; // Δ = W - V0 (pre-rounding)
  readonly verdict: ComparisonVerdict;
  readonly deltaDisplay: SignedDeltaDisplay;
  readonly causeLine: string;
  readonly headlineVerdict: string;
}

export interface ComparisonAbort {
  readonly ok: false;
  readonly reasonCode:
    | 'INVALID_QUANTITY'
    | 'RELAY_FEE_EXCEEDS_MAX'
    | 'NON_POSITIVE_NET_SHARES'
    | 'NEGATIVE_FEE';
  readonly message: string;
}

export type ComparisonResult = ComparisonComputation | ComparisonAbort;

export function computeBufferShares(quantityShares: bigint): bigint {
  return (quantityShares * SWAP_BUFFER_BPS) / BPS_DENOMINATOR;
}

export function computeReferenceValueUsdt(quantityShares: bigint, referenceRate: bigint): bigint {
  return (quantityShares * referenceRate) / UNIT;
}

export function computeNetShares(
  quantityShares: bigint,
  relayFeeShares: bigint,
  maxRelayFeeShares?: bigint
):
  | { readonly ok: true; readonly bufferShares: bigint; readonly netShares: bigint }
  | ComparisonAbort {
  if (quantityShares <= 0n) {
    return {
      ok: false,
      reasonCode: 'INVALID_QUANTITY',
      message: 'Share quantity must be positive.',
    };
  }
  if (relayFeeShares < 0n) {
    return {
      ok: false,
      reasonCode: 'NEGATIVE_FEE',
      message: 'Relay fee estimate cannot be negative.',
    };
  }
  if (
    maxRelayFeeShares !== undefined &&
    maxRelayFeeShares > 0n &&
    relayFeeShares > maxRelayFeeShares
  ) {
    return {
      ok: false,
      reasonCode: 'RELAY_FEE_EXCEEDS_MAX',
      message: 'Relay fee estimate exceeds configured maximum allowance.',
    };
  }
  const bufferShares = computeBufferShares(quantityShares);
  const netShares = quantityShares - relayFeeShares - bufferShares;
  if (netShares <= 0n) {
    return {
      ok: false,
      reasonCode: 'NON_POSITIVE_NET_SHARES',
      message:
        'Relay estimate plus 30 bp swap buffer meets or exceeds share quantity; preview skipped.',
    };
  }
  return { ok: true, bufferShares, netShares };
}

export function evaluateComparison(inputs: ComparisonInputs): ComparisonResult {
  const netCheck = computeNetShares(
    inputs.quantityShares,
    inputs.relayFeeShares,
    inputs.maxRelayFeeShares
  );
  if (!netCheck.ok) {
    return netCheck;
  }

  const referenceValueUsdt = inputs.entryCostUsdt ?? computeReferenceValueUsdt(
    inputs.quantityShares,
    inputs.referenceRate
  );
  const gainBeforeFeeUsdt = inputs.grossWithdrawUsdt - referenceValueUsdt;
  const gainAfterFeeUsdt = inputs.afterRelayUsdt - referenceValueUsdt;
  const deltaUsdt = inputs.modeledDeltaUsdt ?? inputs.afterBufferUsdt - referenceValueUsdt;
  const quoteVsWithdrawDiffAtomic =
    inputs.quoteUnderlyingNeeded - inputs.grossWithdrawUsdt;

  const verdict: ComparisonVerdict =
    deltaUsdt > 0n ? 'Covered' : deltaUsdt < 0n ? 'Short' : 'Break-even';

  const deltaDisplay = formatDeltaForVerdict(deltaUsdt, 4);
  const mode: ComparisonMode = inputs.hasMixedManualInput ? 'scenario' : inputs.mode;
  const actionable = mode === 'live';

  const headlineVerdict =
    verdict === 'Short'
      ? `Short ${deltaDisplay.displayText} USDT`
      : verdict === 'Covered'
        ? `Covered by ${deltaDisplay.displayText} USDT`
        : 'Break-even 0.0000 USDT';

  const causeLine = 'After relay estimate and 30 bp buffer';

  return {
    ok: true,
    mode,
    actionable,
    quantityShares: inputs.quantityShares,
    referenceValueUsdt,
    grossWithdrawUsdt: inputs.grossWithdrawUsdt,
    quoteUnderlyingNeeded: inputs.quoteUnderlyingNeeded,
    quoteVsWithdrawDiffAtomic,
    gainBeforeFeeUsdt,
    relayFeeShares: inputs.relayFeeShares,
    afterRelayUsdt: inputs.afterRelayUsdt,
    gainAfterFeeUsdt,
    bufferShares: netCheck.bufferShares,
    netShares: netCheck.netShares,
    afterBufferUsdt: inputs.afterBufferUsdt,
    deltaUsdt,
    verdict,
    deltaDisplay,
    causeLine,
    headlineVerdict,
  };
}

export function evaluateSnapshotComparison(params: {
  readonly quote: QuantityQuoteSnapshot;
  readonly observation: RateObservation;
  readonly mode: ComparisonMode;
  readonly hasMixedManualInput?: boolean;
  readonly maxRelayFeeShares?: bigint;
}): ComparisonResult {
  return evaluateComparison({
    quantityShares: params.quote.shares,
    referenceRate: params.observation.exchangeRate,
    grossWithdrawUsdt: params.quote.grossWithdrawUsdt,
    quoteUnderlyingNeeded: params.quote.quoteUnderlyingNeeded,
    relayFeeShares: params.quote.relayFeeShares,
    maxRelayFeeShares: params.maxRelayFeeShares,
    afterRelayUsdt: params.quote.afterRelayUsdt,
    afterBufferUsdt: params.quote.afterBufferUsdt,
    mode: params.mode,
    hasMixedManualInput: params.hasMixedManualInput,
  });
}
