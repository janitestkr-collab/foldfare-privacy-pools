import {
  MAX_UINT128_EXCLUSIVE,
  MAX_UINT160_EXCLUSIVE,
  MIN_DEPOSIT_PPUSDT,
} from './constants.ts';

export class DecimalInputError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'DecimalInputError';
    this.code = code;
  }
}

export function parseTokenUnits(raw: string, decimals = 18): bigint {
  if (typeof raw !== 'string') {
    throw new DecimalInputError('INVALID_TYPE', 'Amount must be a decimal string.');
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new DecimalInputError('EMPTY', 'Amount cannot be empty.');
  }
  if (/e/i.test(trimmed)) {
    throw new DecimalInputError('SCIENTIFIC_NOTATION', 'Scientific notation is not accepted.');
  }
  if (trimmed.startsWith('-') || trimmed.startsWith('+')) {
    throw new DecimalInputError('SIGNED_INPUT', 'Negative or signed amounts are not accepted.');
  }
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new DecimalInputError('MALFORMED', `Invalid decimal amount: "${trimmed}".`);
  }

  const [wholePart, fracPart = ''] = trimmed.split('.');
  if (fracPart.length > decimals) {
    throw new DecimalInputError(
      'TOO_MANY_DECIMALS',
      `Amount exceeds ${decimals} decimal places; rounding is disabled.`
    );
  }
  const paddedFrac = fracPart.padEnd(decimals, '0');
  return BigInt(wholePart ?? '0') * 10n ** BigInt(decimals) + BigInt(paddedFrac || '0');
}

export function formatExactUnits(value: bigint, decimals = 18): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

export function formatTrimmedExactUnits(value: bigint, decimals = 18): string {
  const exact = formatExactUnits(value, decimals);
  const [whole, frac] = exact.split('.');
  const trimmedFrac = (frac ?? '').replace(/0+$/, '');
  return trimmedFrac.length > 0 ? `${whole}.${trimmedFrac}` : (whole ?? '0');
}

export function formatDisplayUnits(
  value: bigint,
  decimals = 18,
  displayDecimals = 4
): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const scale = 10n ** BigInt(decimals - displayDecimals);
  const half = scale / 2n;
  const rounded = (abs + half) / scale;
  const factor = 10n ** BigInt(displayDecimals);
  const whole = rounded / factor;
  const frac = (rounded % factor).toString().padStart(displayDecimals, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

export interface SignedDeltaDisplay {
  readonly sign: 'positive' | 'zero' | 'negative';
  readonly displayText: string;
  readonly exactText: string;
  readonly minimalUnitNote: string | null;
}

export function formatDeltaForVerdict(delta: bigint, displayDecimals = 4): SignedDeltaDisplay {
  const sign = delta > 0n ? 'positive' : delta < 0n ? 'negative' : 'zero';
  const abs = delta < 0n ? -delta : delta;
  const exactText = formatExactUnits(delta, 18);
  const threshold = 10n ** BigInt(18 - displayDecimals);

  if (abs > 0n && abs < threshold) {
    const prefix = sign === 'positive' ? '+' : '−';
    return {
      sign,
      displayText: `${prefix}<0.${'0'.repeat(displayDecimals - 1)}1`,
      exactText,
      minimalUnitNote: `${prefix}${abs.toString()} atomic unit${abs === 1n ? '' : 's'}`,
    };
  }

  return {
    sign,
    displayText: formatDisplayUnits(abs, 18, displayDecimals),
    exactText,
    minimalUnitNote: null,
  };
}

export interface ShareValidationResult {
  readonly valid: boolean;
  readonly canRequestQuote: boolean;
  readonly meetsNewDepositMinimum: boolean;
  readonly evaluationScope: 'invalid' | 'existing-note-only' | 'deposit-and-exit';
  readonly reason: string | null;
}

export function validateShareQuantity(
  quantity: bigint,
  minDeposit: bigint = MIN_DEPOSIT_PPUSDT
): ShareValidationResult {
  if (quantity <= 0n) {
    return {
      valid: false,
      canRequestQuote: false,
      meetsNewDepositMinimum: false,
      evaluationScope: 'invalid',
      reason: 'Quantity must be greater than 0; no quote request will be sent.',
    };
  }
  if (quantity < minDeposit) {
    return {
      valid: true,
      canRequestQuote: true,
      meetsNewDepositMinimum: false,
      evaluationScope: 'existing-note-only',
      reason:
        'Below Entrypoint minimum for a new deposit (10 ppUSDT); only existing-note exit math applies.',
    };
  }
  return {
    valid: true,
    canRequestQuote: true,
    meetsNewDepositMinimum: true,
    evaluationScope: 'deposit-and-exit',
    reason: null,
  };
}

export function validateDepositProofRange(input: {
  tokenId: string | bigint;
  value: bigint;
}): { readonly valid: boolean; readonly error: string | null } {
  if (input.value < 0n || input.value >= MAX_UINT128_EXCLUSIVE) {
    return {
      valid: false,
      error: 'Deposit proof value must satisfy 0 <= value < 2^128.',
    };
  }

  let tokenBigInt: bigint;
  if (typeof input.tokenId === 'bigint') {
    tokenBigInt = input.tokenId;
  } else {
    const trimmed = input.tokenId.trim();
    if (!/^0x[0-9a-fA-F]+$/.test(trimmed)) {
      return { valid: false, error: 'tokenId must be a hex string.' };
    }
    tokenBigInt = BigInt(trimmed);
  }

  if (tokenBigInt <= 0n || tokenBigInt >= MAX_UINT160_EXCLUSIVE) {
    return {
      valid: false,
      error: 'tokenId exceeds 160-bit EVM address range.',
    };
  }

  return { valid: true, error: null };
}

export function validateAssetDecimals(config: {
  symbol: string;
  observedDecimals: number;
  expectedDecimals: number;
}): { readonly valid: boolean; readonly error: string | null } {
  if (config.observedDecimals !== config.expectedDecimals) {
    return {
      valid: false,
      error: `Chain config mismatch for ${config.symbol}: expected ${config.expectedDecimals} decimals, observed ${config.observedDecimals}.`,
    };
  }
  return { valid: true, error: null };
}

export function formatAaveRayApr(liquidityRateRay: bigint): {
  readonly percentDisplay: string;
  readonly percentExact: string;
  readonly label: string;
} {
  // 1 ray = 10^27 = 100%, so 1% = 10^25
  const pctScale = 10n ** 25n;
  const whole = liquidityRateRay / pctScale;
  const rem = (liquidityRateRay % pctScale).toString().padStart(25, '0').replace(/0+$/, '');
  const percentExact = rem.length > 0 ? `${whole.toString()}.${rem}%` : `${whole.toString()}%`;
  // Display rounded to 4 decimal places
  const rounded4 = (liquidityRateRay + 10n ** 21n / 2n) / 10n ** 21n;
  const dispWhole = rounded4 / 10_000n;
  const dispFrac = (rounded4 % 10_000n).toString().padStart(4, '0');
  return {
    percentDisplay: `${dispWhole.toString()}.${dispFrac}%`,
    percentExact,
    label: 'Aave v3 USDT simple annual supply rate (APR · informational only)',
  };
}
