import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, parseAbi } from 'viem';
import {
  computeBufferShares,
  computeNetShares,
  computeReferenceValueUsdt,
  evaluateComparison,
  evaluateSnapshotComparison,
} from '../../src/domain/comparison.ts';
import {
  CONTRACTS,
  FIXED_DEPOSIT_VECTOR,
  MIN_DEPOSIT_PPUSDT,
  REPLAY_RATE_OBSERVATIONS,
  REPLAY_SNAPSHOT,
  UNIT,
} from '../../src/domain/constants.ts';
import {
  DecimalInputError,
  formatAaveRayApr,
  formatDeltaForVerdict,
  formatTrimmedExactUnits,
  parseTokenUnits,
  validateAssetDecimals,
  validateDepositProofRange,
  validateShareQuantity,
} from '../../src/domain/decimal.ts';
import {
  assertAaveReserveMatches,
  assertBlockHashParity,
  assertChain56,
  assertJsonRpcSuccess,
  assertNoBnbOutputInvented,
  assertNonEmptyBytecode,
  assertPoolIdentity,
  assertReadOnlyRpcCall,
  assertRelayerCapabilities,
  assertRouterWiring,
  deriveSnapshotPresentation,
  evaluateAspRootSync,
  fetchWithSingleRetry,
  isQuoteFresh,
  resolveSwapFeeFromQuoteOnly,
  sanitizeRateHistory,
  validateSwapQuoteRequest,
  verifyUnsignedYieldPreview,
} from '../../src/domain/guards.ts';
import { SessionLifecycle } from '../../src/domain/lifecycle.ts';
import { formatDisplayUnits } from '../../src/domain/decimal.ts';
import { entryRate, parseBalance, planExit } from '../../src/domain/planner.ts';
import {
  DEFAULT_DISCLOSED_FIELDS,
  buildReviewerSlipPreview,
  createReviewerCopy,
  describeInferenceRisks,
  verifyReviewerCopy,
} from '../../src/domain/reviewer-copy.ts';
import {
  CircuitIntegrityError,
  createVerifiedMemoryArtifacts,
  verifyAllDepositArtifacts,
} from '../../src/services/circuit-integrity.ts';
import { generateAndVerifySampleDepositProof } from '../../src/services/deposit-proof.ts';
import { fetchLivePublicSnapshot } from '../../src/services/public-data.ts';
import { deriveStealthReceivePreview } from '../../src/services/stealth-preview.ts';
import {
  callReadOnlyRpc,
  checkDepositProofOnChain,
  doubleFlipG2,
} from '../../src/services/verifier-rpc.ts';

// Strictly block any accidental outbound network calls during offline unit tests
const originalFetch = globalThis.fetch;
globalThis.fetch = (() => {
  throw new Error('Outbound fetch is disabled during offline T01-T60 unit tests.');
}) as typeof fetch;

const repoRoot = process.cwd();
const loadRealCircuitBytes = () => ({
  wasm: new Uint8Array(readFileSync(join(repoRoot, 'public/circuits/deposit/deposit.wasm'))),
  zkey: new Uint8Array(readFileSync(join(repoRoot, 'public/circuits/deposit/groth16_pkey.zkey'))),
  vkey: new Uint8Array(readFileSync(join(repoRoot, 'public/circuits/deposit/groth16_vkey.json'))),
});

test('T01: 10 shares string parses to exact 10^19 atomic units', () => {
  assert.equal(parseTokenUnits('10'), 10_000_000_000_000_000_000n);
});

test('T02: 18th decimal digit 1 parses to 1 atomic unit', () => {
  assert.equal(parseTokenUnits('0.000000000000000001'), 1n);
});

test('T03: 19 decimal places rejected without rounding', () => {
  assert.throws(() => parseTokenUnits('0.0000000000000000001'), DecimalInputError);
});

test('T04: negative, scientific notation, NaN, and blank inputs rejected with no verdict', () => {
  for (const bad of ['-1', '-0.1', '1e18', '1E-3', 'NaN', '', '   ', 'abc']) {
    assert.throws(() => parseTokenUnits(bad), DecimalInputError);
  }
});

test('T05: Q=0 disallows quote requests', () => {
  const res = validateShareQuantity(0n);
  assert.equal(res.valid, false);
  assert.equal(res.canRequestQuote, false);
});

test('T06: Q=10^19-1 is below new deposit minimum and distinguished from existing-note math', () => {
  const res = validateShareQuantity(MIN_DEPOSIT_PPUSDT - 1n);
  assert.equal(res.valid, true);
  assert.equal(res.meetsNewDepositMinimum, false);
  assert.equal(res.evaluationScope, 'existing-note-only');
});

test('T07: Q=10^19 satisfies new deposit minimum', () => {
  const res = validateShareQuantity(MIN_DEPOSIT_PPUSDT);
  assert.equal(res.valid, true);
  assert.equal(res.meetsNewDepositMinimum, true);
  assert.equal(res.evaluationScope, 'deposit-and-exit');
});

test('T08: value >= 2^128 rejected for deposit proof', () => {
  const res = validateDepositProofRange({ tokenId: CONTRACTS.ppUSDT, value: 1n << 128n });
  assert.equal(res.valid, false);
});

test('T09: tokenId exceeding 160 bits rejected', () => {
  const res = validateDepositProofRange({
    tokenId: `0x${(1n << 160n).toString(16)}`,
    value: 10n * UNIT,
  });
  assert.equal(res.valid, false);
});

test('T10: USDT misconfigured as 6 decimals triggers chain config mismatch', () => {
  const res = validateAssetDecimals({
    symbol: 'USDT',
    observedDecimals: 6,
    expectedDecimals: 18,
  });
  assert.equal(res.valid, false);
  assert.match(res.error ?? '', /mismatch/i);
});

test('T11: reference record id=2 reproduces exact V0 table values for 10 and 100 ppUSDT', () => {
  const sep4 = REPLAY_RATE_OBSERVATIONS[0]!;
  assert.equal(sep4.id, 2);
  assert.equal(computeReferenceValueUsdt(10n * UNIT, sep4.exchangeRate), 10_000_110_926_670_634_360n);
  assert.equal(computeReferenceValueUsdt(100n * UNIT, sep4.exchangeRate), 100_001_109_266_706_343_600n);
});

test('T12: 10 shares quote vs quoteWithdraw preserves exact 3 atomic unit difference', () => {
  const res = evaluateSnapshotComparison({
    quote: REPLAY_SNAPSHOT.quotes[10],
    observation: REPLAY_RATE_OBSERVATIONS[0]!,
    mode: 'replay',
  });
  assert.equal(res.ok, true);
  assert.equal(res.quoteVsWithdrawDiffAtomic, 3n);
});

test('T13: 10 shares after relay fee F alone remains positive (A - V0 > 0)', () => {
  const res = evaluateSnapshotComparison({
    quote: REPLAY_SNAPSHOT.quotes[10],
    observation: REPLAY_RATE_OBSERVATIONS[0]!,
    mode: 'replay',
  });
  assert.equal(res.ok, true);
  assert.equal(res.gainAfterFeeUsdt > 0n, true);
});

test('T14: 10 shares with 30 bp buffer yields exact Δ = -25425499407783572 (Short)', () => {
  const res = evaluateSnapshotComparison({
    quote: REPLAY_SNAPSHOT.quotes[10],
    observation: REPLAY_RATE_OBSERVATIONS[0]!,
    mode: 'replay',
  });
  assert.equal(res.ok, true);
  assert.equal(res.deltaUsdt, -25_425_499_407_783_572n);
  assert.equal(res.verdict, 'Short');
});

test('T15: 100 shares with 30 bp buffer yields exact Δ = +261044522349196598 (Covered)', () => {
  const res = evaluateSnapshotComparison({
    quote: REPLAY_SNAPSHOT.quotes[100],
    observation: REPLAY_RATE_OBSERVATIONS[0]!,
    mode: 'replay',
  });
  assert.equal(res.ok, true);
  assert.equal(res.deltaUsdt, 261_044_522_349_196_598n);
  assert.equal(res.verdict, 'Covered');
});

test('T16: F + H >= Q aborts before any negative withdraw preview', () => {
  const res = computeNetShares(10n * UNIT, 9_980_000_000_000_000_000n);
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.reasonCode, 'NON_POSITIVE_NET_SHARES');
});

test('T17: relay fee exceeding maximum allowance aborts', () => {
  const res = computeNetShares(10n * UNIT, 5n * UNIT, 1n * UNIT);
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.reasonCode, 'RELAY_FEE_EXCEEDS_MAX');
});

test('T18: buffer H floors fractional remainders', () => {
  // 333 * 30 / 10000 = 0.999 -> floor = 0; 334 * 30 / 10000 = 1.002 -> floor = 1
  assert.equal(computeBufferShares(333n), 0n);
  assert.equal(computeBufferShares(334n), 1n);
});

test('T19: Δ = 0 produces exact Break-even verdict', () => {
  const sep4 = REPLAY_RATE_OBSERVATIONS[0]!;
  const v0 = computeReferenceValueUsdt(10n * UNIT, sep4.exchangeRate);
  const res = evaluateComparison({
    quantityShares: 10n * UNIT,
    referenceRate: sep4.exchangeRate,
    grossWithdrawUsdt: v0 + 100n,
    quoteUnderlyingNeeded: v0 + 103n,
    relayFeeShares: 10n,
    afterRelayUsdt: v0 + 50n,
    afterBufferUsdt: v0,
    mode: 'replay',
  });
  assert.equal(res.ok, true);
  if (res.ok) assert.equal(res.verdict, 'Break-even');
});

test('T20: Δ = ±1 preserves sign before rounding and includes minimal atomic unit note', () => {
  const pos = formatDeltaForVerdict(1n);
  const neg = formatDeltaForVerdict(-1n);
  assert.equal(pos.sign, 'positive');
  assert.match(pos.minimalUnitNote ?? '', /\+1 atomic unit/);
  assert.equal(neg.sign, 'negative');
  assert.match(neg.minimalUnitNote ?? '', /−1 atomic unit/);
});

test('T21: missing feeBPS on ppUSDT never substitutes 0 or 10bp; uses getSwapQuote feeAmount only', () => {
  const missing = resolveSwapFeeFromQuoteOnly({ assetFeeBps: undefined, swapQuoteFeeAmount: undefined });
  assert.equal(missing.ok, false);
  const present = resolveSwapFeeFromQuoteOnly({
    assetFeeBps: undefined,
    swapQuoteFeeAmount: '56901985092668563',
  });
  assert.equal(present.ok, true);
  assert.equal(present.feeShares, 56_901_985_092_668_563n);
});

test('T22: disabled ppUSDT asset locks verdict', () => {
  const cap = assertRelayerCapabilities({
    swapsSupported: true,
    approvedZap: true,
    processors: [CONTRACTS.ppRouter],
    poolPaused: false,
    ppUsdtPaused: false,
    ppUsdtEnabled: false,
    usdtDirectEnabled: false,
  });
  assert.equal(cap.verdictLocked, true);
  assert.equal(cap.allowSwapVerdict, false);
});

test('T23: disabled direct USDT deposit exposes ppUSDT path only', () => {
  const cap = assertRelayerCapabilities({
    swapsSupported: true,
    approvedZap: true,
    processors: [CONTRACTS.ppRouter],
    poolPaused: false,
    ppUsdtPaused: false,
    ppUsdtEnabled: true,
    usdtDirectEnabled: false,
  });
  assert.equal(cap.exposeDirectUsdtPath, false);
  assert.equal(cap.verdictLocked, false);
});

test('T24: chainId 97 and 11155111 block chain 56 live display', () => {
  assert.equal(assertChain56(97).ok, false);
  assert.equal(assertChain56(11155111).ok, false);
  assert.equal(assertChain56(56).ok, true);
});

test('T25: mismatched poolId or entrypoint blocks data mixing', () => {
  assert.equal(
    assertPoolIdentity({ chainId: 56, poolId: 1, entrypoint: CONTRACTS.entrypoint }).ok,
    false
  );
  assert.equal(
    assertPoolIdentity({ chainId: 56, poolId: 3, entrypoint: CONTRACTS.usdt }).ok,
    false
  );
});

test('T26: empty bytecode fails connection check', () => {
  assert.equal(assertNonEmptyBytecode('PoolVault', '0x').ok, false);
  assert.equal(assertNonEmptyBytecode('PoolVault', '').ok, false);
  assert.equal(assertNonEmptyBytecode('PoolVault', '0x60806040').ok, true);
});

test('T27: tampered PPRouter.VAULT aborts', () => {
  assert.equal(
    assertRouterWiring({
      vault: CONTRACTS.usdt,
      underlying: CONTRACTS.usdt,
      aToken: CONTRACTS.aBnbUSDT,
      zap: CONTRACTS.zap,
    }).ok,
    false
  );
});

test('T28: mismatched A_TOKEN or UNDERLYING aborts', () => {
  assert.equal(
    assertRouterWiring({
      vault: CONTRACTS.ppUSDT,
      underlying: CONTRACTS.ppUSDT,
      aToken: CONTRACTS.aBnbUSDT,
      zap: CONTRACTS.zap,
    }).ok,
    false
  );
  assert.equal(
    assertRouterWiring({
      vault: CONTRACTS.ppUSDT,
      underlying: CONTRACTS.usdt,
      aToken: CONTRACTS.usdt,
      zap: CONTRACTS.zap,
    }).ok,
    false
  );
});

test('T29: approvedZaps=false disables swap verdict', () => {
  const cap = assertRelayerCapabilities({
    swapsSupported: true,
    approvedZap: false,
    processors: [CONTRACTS.ppRouter],
    poolPaused: false,
    ppUsdtPaused: false,
    ppUsdtEnabled: true,
    usdtDirectEnabled: false,
  });
  assert.equal(cap.allowSwapVerdict, false);
});

test('T30: swapsSupported=false prevents swap quote requests', () => {
  const cap = assertRelayerCapabilities({
    swapsSupported: false,
    approvedZap: true,
    processors: [CONTRACTS.ppRouter],
    poolPaused: false,
    ppUsdtPaused: false,
    ppUsdtEnabled: true,
    usdtDirectEnabled: false,
  });
  assert.equal(cap.allowSwapQuote, false);
});

test('T31: missing PPRouter in processors marks relayed yield unverified', () => {
  const cap = assertRelayerCapabilities({
    swapsSupported: true,
    approvedZap: true,
    processors: [CONTRACTS.poolVault],
    poolPaused: false,
    ppUsdtPaused: false,
    ppUsdtEnabled: true,
    usdtDirectEnabled: false,
  });
  assert.equal(cap.relayedYieldVerified, false);
});

test('T32: paused=true forbids availableNow marker', () => {
  const cap = assertRelayerCapabilities({
    swapsSupported: true,
    approvedZap: true,
    processors: [CONTRACTS.ppRouter],
    poolPaused: true,
    ppUsdtPaused: false,
    ppUsdtEnabled: true,
    usdtDirectEnabled: false,
  });
  assert.equal(cap.availableNow, false);
});

test('T33: Aave reserve[8] mismatch hides supply rate', () => {
  assert.equal(assertAaveReserveMatches(CONTRACTS.usdt).ok, false);
  assert.equal(assertAaveReserveMatches(CONTRACTS.aBnbUSDT).ok, true);
});

test('T34: currentLiquidityRate ray converts with exact decimal and APR label', () => {
  const apr = formatAaveRayApr(14_764_503_506_427_307_790_526_560n);
  assert.equal(apr.percentDisplay, '1.4765%');
  assert.equal(apr.percentExact, '1.476450350642730779052656%');
  assert.match(apr.label, /APR/i);
});

test('T35: first page of rate-history never labels last row as latest', () => {
  const out = sanitizeRateHistory({
    rawSnapshots: Array.from({ length: 1000 }, (_, i) => ({
      id: String(i + 1),
      exchangeRate: String(1_000_000_000_000_000_000n + BigInt(i)),
      shareDecimals: 18,
      assetDecimals: 18,
      feeBps: 2000,
      observationBlock: String(120_000_000 + i * 100),
      observationTimestamp: new Date(Date.parse('2026-09-04T00:00:00Z') + i * 3600_000).toISOString(),
    })),
    lastSyncedId: 3995,
  });
  assert.equal(out.isFirstPageOnly, true);
  assert.equal(out.canLabelLastAsLatest, false);
});

test('T36: missing, duplicate, or non-monotonic historical observations are filtered out', () => {
  const out = sanitizeRateHistory({
    rawSnapshots: [
      {
        id: '2',
        exchangeRate: '1000011092667063436',
        shareDecimals: 18,
        assetDecimals: 18,
        feeBps: 2000,
        observationBlock: '119974051',
        observationTimestamp: '2026-09-04T19:24:03Z',
      },
      // Duplicate id
      {
        id: '2',
        exchangeRate: '1000011092667063436',
        shareDecimals: 18,
        assetDecimals: 18,
        feeBps: 2000,
        observationBlock: '119974051',
        observationTimestamp: '2026-09-04T19:24:03Z',
      },
      // Non-monotonic block
      {
        id: '4',
        exchangeRate: '1000013499600141566',
        shareDecimals: 18,
        assetDecimals: 18,
        feeBps: 2000,
        observationBlock: '119000000',
        observationTimestamp: '2026-09-04T20:24:03Z',
      },
      // Invalid rate
      {
        id: '6',
        exchangeRate: 'NaN',
        shareDecimals: 18,
        assetDecimals: 18,
        feeBps: 2000,
        observationBlock: '119990050',
        observationTimestamp: '2026-09-04T21:24:03Z',
      },
    ],
  });
  assert.equal(out.observations.length, 1);
  assert.equal(out.droppedCount, 3);
});

test('T37: ASP root mismatch holds live verdict', () => {
  const ev = evaluateAspRootSync({ aspRoot: '123', registryRoot: '456' });
  assert.equal(ev.synced, false);
  assert.equal(ev.holdLiveVerdict, true);
});

test('T38: ASP root sync makes zero membership claim', () => {
  const ev = evaluateAspRootSync({ aspRoot: '999', registryRoot: '999' });
  assert.equal(ev.synced, true);
  assert.equal(ev.membershipClaim, 'No membership claim');
});

test('T39: block hash change discards inconsistent batch', () => {
  assert.equal(assertBlockHashParity('0xaaaa', '0xbbbb').ok, false);
  assert.equal(assertBlockHashParity('0xaaaa', '0xAAAA').ok, true);
});

test('T40: HTTP 200 with JSON-RPC error object treated as failure', () => {
  const res = assertJsonRpcSuccess({ error: { code: -32602, message: 'exceeded block range' } });
  assert.equal(res.ok, false);
});

test('T41: HTTP 429 or transient error retries at most once before failing back to Replay', async () => {
  let calls = 0;
  const res = await fetchWithSingleRetry(
    async () => {
      calls += 1;
      return new Response('rate limited', { status: 429 });
    },
    undefined,
    5
  );
  assert.equal(calls, 2);
  assert.equal(res.status, 429);
});

test('T42: quote older than 60s removes live current freshness marker', () => {
  const now = 1_700_000_100_000;
  assert.equal(isQuoteFresh(now - 59_000, now), true);
  assert.equal(isQuoteFresh(now - 61_000, now), false);
});

test('T43: commit=true or non-standard recipient blocked before request', () => {
  assert.equal(
    validateSwapQuoteRequest({
      commit: true,
      recipient: CONTRACTS.exampleRecipient,
      dustRecipient: CONTRACTS.exampleRecipient,
    }).ok,
    false
  );
  assert.equal(
    validateSwapQuoteRequest({
      commit: false,
      recipient: '0x2222222222222222222222222222222222222222',
      dustRecipient: CONTRACTS.exampleRecipient,
    }).ok,
    false
  );
});

test('T44: fee-only swap response never displays an invented BNB output amount', () => {
  const out = assertNoBnbOutputInvented({ feeAmount: '56901985092668563' });
  assert.equal(out.showBnbOutput, false);
  assert.match(out.label, /Before BNB conversion/i);
});

test('T45: 1-byte tamper in deposit.wasm stops execution before proving', async () => {
  const raw = loadRealCircuitBytes();
  raw.wasm[10] = (raw.wasm[10] ?? 0) ^ 0xff;
  await assert.rejects(() => verifyAllDepositArtifacts(raw), CircuitIntegrityError);
});

test('T46: replaced groth16_pkey.zkey triggers SHA-256 hash mismatch', async () => {
  const raw = loadRealCircuitBytes();
  raw.zkey[10] = (raw.zkey[10] ?? 0) ^ 0x01;
  await assert.rejects(() => verifyAllDepositArtifacts(raw), CircuitIntegrityError);
});

test('T47: parsed object vkey rejected while raw Uint8Array bytes pass', async () => {
  const raw = loadRealCircuitBytes();
  const parsedVkey = JSON.parse(new TextDecoder().decode(raw.vkey)) as unknown;
  await assert.rejects(
    () => verifyAllDepositArtifacts({ wasm: raw.wasm, zkey: raw.zkey, vkey: parsedVkey }),
    CircuitIntegrityError
  );
  const verified = await verifyAllDepositArtifacts(raw);
  const loader = createVerifiedMemoryArtifacts(verified);
  const vkeyBytes = await loader.getVerificationKey('deposit');
  assert.ok(vkeyBytes instanceof Uint8Array);
});

test('Custom UTC entry, additional gas and first covered atomic share', () => {
  const s = REPLAY_SNAPSHOT;
  const entry = entryRate(s, '2026-09-11');
  assert.equal(entry.exchangeRate, (s.observations[0]!.exchangeRate * 2n + s.observations[1]!.exchangeRate) / 3n);
  const q = parseBalance('42.123456789012345678');
  const base = planExit(s, entry, q, 0n);
  const cost = planExit(s, entry, q, UNIT / 100n);
  assert.ok(cost.comparison.ok && base.comparison.ok);
  assert.equal(base.comparison.afterBufferUsdt - cost.comparison.afterBufferUsdt, UNIT / 100n);
  assert.ok(cost.dragBps > base.dragBps && cost.threshold! > base.threshold!);
  for (const offset of [-1n, 0n]) {
    const { comparison } = planExit(s, entry, cost.threshold! + offset, UNIT / 100n);
    assert.ok(comparison.ok);
    assert.equal(comparison.deltaUsdt >= 0n, offset === 0n);
  }
  assert.equal(planExit(s, entryRate(s, '2026-12-18'), q, 0n).threshold, null);
  assert.throws(() => parseBalance('100000.01'));
  assert.throws(() => entryRate(s, '2026-09-03'));
});

test('Fractional balance binds the SDK commitment and value + 1 countercheck', async () => {
  const sharesAtomic = parseBalance('42.123456789012345678');
  const out = await generateAndVerifySampleDepositProof({
    verifiedArtifacts: await verifyAllDepositArtifacts(loadRealCircuitBytes()),
    sharesAtomic, mode: 'fresh-ephemeral',
  });
  assert.equal(BigInt(out.formattedProof.pubSignals[2]), sharesAtomic);
  assert.equal(BigInt(out.formattedProof.pubSignals[0]), BigInt(out.commitment));
  assert.ok(out.localVerified && !out.tamperedLocalVerified);
});

let cachedFixedProofOut: Awaited<ReturnType<typeof generateAndVerifySampleDepositProof>> | null =
  null;

async function getFixedProofOut() {
  if (!cachedFixedProofOut) {
    const verified = await verifyAllDepositArtifacts(loadRealCircuitBytes());
    cachedFixedProofOut = await generateAndVerifySampleDepositProof({
      verifiedArtifacts: verified,
      sharesAtomic: REPLAY_SNAPSHOT.quotes[10].shares,
      mode: 'fixed-vector',
    });
  }
  return cachedFixedProofOut;
}

test('T48: fixed vector matches commitment, 4 public signals, local verifyDeposit=true, and hides unverified unsigned yield summary', async () => {
  const out = await getFixedProofOut();
  assert.equal(out.commitment.toLowerCase(), FIXED_DEPOSIT_VECTOR.expectedCommitment.toLowerCase());
  assert.equal(out.publicSignals.length, 4);
  assert.equal(out.localVerified, true);
  assert.equal(out.unsignedYieldSummary, null);
});

test('T49: value + 1 against the same deposit proof returns false', async () => {
  const out = await getFixedProofOut();
  assert.equal(out.tamperedLocalVerified, false);
});

test('T50: double-flipping G2 coordinates fails verification and differs from formatForChain', async () => {
  const out = await getFixedProofOut();
  assert.equal(out.doubleFlippedG2Rejected, true);
  const formatted = {
    pA: [BigInt(out.formattedProof.pA[0]), BigInt(out.formattedProof.pA[1])] as const,
    pB: [
      [BigInt(out.formattedProof.pB[0][0]), BigInt(out.formattedProof.pB[0][1])] as const,
      [BigInt(out.formattedProof.pB[1][0]), BigInt(out.formattedProof.pB[1][1])] as const,
    ] as const,
    pC: [BigInt(out.formattedProof.pC[0]), BigInt(out.formattedProof.pC[1])] as const,
    pubSignals: [
      BigInt(out.formattedProof.pubSignals[0]),
      BigInt(out.formattedProof.pubSignals[1]),
      BigInt(out.formattedProof.pubSignals[2]),
      BigInt(out.formattedProof.pubSignals[3]),
    ] as const,
  };
  const flipped = doubleFlipG2(formatted);
  assert.notDeepEqual(flipped.pB, formatted.pB);

  const curve = (globalThis as { curve_bn128?: { terminate?: () => Promise<void> } }).curve_bn128;
  if (curve?.terminate) {
    await curve.terminate();
  }
});

test('T51: regenerating stealth ephemeral key rotates derived stealth receive address', () => {
  const first = deriveStealthReceivePreview();
  const second = deriveStealthReceivePreview(first.metaAddress);
  assert.notEqual(first.stealthAddress.toLowerCase(), second.stealthAddress.toLowerCase());
  assert.notEqual(first.ephemeralPubKey.toLowerCase(), second.ephemeralPubKey.toLowerCase());
});

test('T52: write RPC methods and ERC-20 approve calldata blocked before send', () => {
  assert.equal(assertReadOnlyRpcCall('eth_sendTransaction').ok, false);
  assert.equal(assertReadOnlyRpcCall('eth_sendRawTransaction').ok, false);
  assert.equal(assertReadOnlyRpcCall('personal_sign').ok, false);
  assert.equal(assertReadOnlyRpcCall('eth_call', '0x095ea7b3000000000000').ok, false);
  assert.equal(assertReadOnlyRpcCall('eth_call', '0x43753b4d000000000000').ok, true);
});

test('T53: tampered unsigned yield destination or calldata fails guard (hides preview)', () => {
  const base = {
    expectedRouter: CONTRACTS.ppRouter,
    expectedShares: 10n * UNIT,
    expectedMaxUnderlyingIn: 10_200_000_000_000_000_000n,
    expectedPublicSignals: [1n, 2n, 10n * UNIT, 3n] as const,
    txTo: CONTRACTS.ppRouter,
    decodedFunctionName: 'depositExactShares',
    decodedSharesFromSignals: 10n * UNIT,
    decodedMaxUnderlyingIn: 10_200_000_000_000_000_000n,
    decodedPublicSignals: [1n, 2n, 10n * UNIT, 3n] as const,
  };
  assert.equal(verifyUnsignedYieldPreview(base).ok, true);
  assert.equal(verifyUnsignedYieldPreview({ ...base, txTo: CONTRACTS.usdt }).ok, false);
  assert.equal(
    verifyUnsignedYieldPreview({ ...base, decodedMaxUnderlyingIn: 1n }).ok,
    false
  );
});

const reviewerModel = { assumptions: 'Standard model', extraGas: '0', exitRate: '1006212731102114002' };

test('Custom relay replaces the public fee even at zero', () => {
  const s = REPLAY_SNAPSHOT;
  const q = parseBalance('42.5');
  for (const fee of [0n, UNIT / 10n]) {
    const { comparison: c } = planExit(s, s.observations[0]!, q, 0n, { relayFeeShares: fee });
    assert.ok(c.ok);
    assert.equal(c.afterRelayUsdt, (q - fee) * s.currentExchangeRate / UNIT);
    assert.equal(c.relayFeeShares, fee);
  }
});

test('A fixed entry total replaces the interpolated basis without reducing payout', () => {
  const s = REPLAY_SNAPSHOT;
  const entry = entryRate(s, '2026-11-12');
  assert.deepEqual(entry.bounds, ['2026-10-16', '2026-12-18']);
  const q = parseBalance('42.5');
  const original = planExit(s, entry, q, 0n);
  const override = { entryCostUsdt: 42n * UNIT };
  const { comparison: c, threshold } = planExit(s, entry, q, 0n, override);
  assert.ok(original.comparison.ok && c.ok && threshold);
  assert.equal(c.afterBufferUsdt, original.comparison.afterBufferUsdt);
  assert.equal(c.deltaUsdt, c.afterBufferUsdt - override.entryCostUsdt);
  assert.ok(planExit(s, entry, threshold, 0n, override).headroomUsdt >= 0n);
  assert.ok(planExit(s, entry, threshold - 1n, 0n, override).headroomUsdt < 0n);
});

test('42.5 shares flip from headroom to shortfall at 0.08 extra gas', () => {
  const s = REPLAY_SNAPSHOT;
  const calc = (gas: bigint) => planExit(s, s.observations[0]!, parseBalance('42.5'), gas);
  assert.equal(calc(0n).threshold, 17987903699891294711n);
  assert.equal(formatDisplayUnits(calc(0n).headroomUsdt), '0.0780');
  assert.equal(formatDisplayUnits(calc(8n * UNIT / 100n).headroomUsdt), '-0.0020');
});

test('Reviewer calculation fields are opt-in and included in offline verification', async () => {
  const fields = { route: 'BNB', block: '140008501', reference: 'Sep 4', quantity: '425',
    fee: '1', buffer: '1', delta: '2', assumptions: 'Private total cost', extraGas: '59', exitRate: '102' };
  const { payload: minimal } = await createReviewerCopy({ fields, disclose: DEFAULT_DISCLOSED_FIELDS });
  assert.deepEqual(minimal.disclosedFields.map(f => f.key), ['route', 'block']);
  assert.match(minimal.boundary, /recalculation unavailable/);
  assert.ok(!JSON.stringify(minimal).includes(fields.assumptions));
  const { payload } = await createReviewerCopy({ fields,
    disclose: ['quantity', 'reference', 'fee', 'assumptions', 'extraGas', 'exitRate'] });
  assert.match(payload.boundary, /can recalculate/);
  assert.deepEqual(payload.disclosedFields.slice(-3).map(f => f.value), [fields.assumptions, '59', '102']);
  assert.ok((await verifyReviewerCopy(payload, payload.root)).valid);
});

test('T54: identical public fields with different random salts produce different Merkle roots', async () => {
  const fields = {
    ...reviewerModel, route: 'BNB Chain (56) · ppUSDT to BNB',
    block: '140008501 · 0xa3e5',
    reference: 'id=2',
    quantity: '10000000000000000000',
    fee: '56901985092668563',
    buffer: '30000000000000000',
    delta: '-25425499407783572',
  };
  const a = await createReviewerCopy({ fields, disclose: DEFAULT_DISCLOSED_FIELDS });
  const b = await createReviewerCopy({ fields, disclose: DEFAULT_DISCLOSED_FIELDS });
  assert.notEqual(a.payload.root, b.payload.root);
});

test('T55: tampering any disclosed field causes offline Merkle path verification to fail', async () => {
  const fields = {
    ...reviewerModel, route: 'BNB Chain (56) · ppUSDT to BNB',
    block: '140008501 · 0xa3e5',
    reference: 'id=2',
    quantity: '10000000000000000000',
    fee: '56901985092668563',
    buffer: '30000000000000000',
    delta: '-25425499407783572',
  };
  const { payload } = await createReviewerCopy({ fields, disclose: DEFAULT_DISCLOSED_FIELDS });
  const validRes = await verifyReviewerCopy(payload, payload.root);
  assert.equal(validRes.valid, true);

  const tampered = structuredClone(payload);
  (tampered.disclosedFields[1] as { value: string }).value = '140008502 · 0xa3e5';
  const badRes = await verifyReviewerCopy(tampered, payload.root);
  assert.equal(badRes.valid, false);
});

test('T56: exported reviewer copy contains zero unselected values, salts, proofs, or keys', async () => {
  const fields = {
    ...reviewerModel, route: 'BNB Chain (56) · ppUSDT to BNB',
    block: '140008501 · 0xa3e5',
    reference: 'id=2-secret-ref',
    quantity: '10000000000000000000',
    fee: '56901985092668563',
    buffer: '30000000000000000',
    delta: '-25425499407783572',
  };
  const { payload } = await createReviewerCopy({ fields, disclose: ['route', 'block'] });
  const serialized = JSON.stringify(payload);
  assert.equal(payload.disclosedFields.length, 2);
  assert.equal(serialized.includes('10000000000000000000'), false);
  assert.equal(serialized.includes('56901985092668563'), false);
  assert.equal(serialized.includes('-25425499407783572'), false);
  assert.equal(serialized.includes('id=2-secret-ref'), false);
  assert.equal(serialized.includes('pi_a'), false);
  assert.equal(serialized.includes('depositSecret'), false);
});

test('T57: slow response after newer share selection is discarded by generation guard', () => {
  const lc = new SessionLifecycle({
    onTerminateWorker: () => {},
    onResetStateAndDom: () => {},
  });
  const slowTicket = lc.beginOperation('proof');
  const newerTicket = lc.beginOperation('proof');
  assert.equal(slowTicket.signal.aborted, true);
  assert.equal(slowTicket.isCurrent(), false);
  assert.equal(newerTicket.isCurrent(), true);
  lc.stopIdleTimer();
});

test('T58: wipeAll terminates worker, aborts operations, zeroes buffers, revokes URLs, and ignores late events', () => {
  let workerTerminated = 0;
  let domReset = 0;
  const lc = new SessionLifecycle({
    onTerminateWorker: () => {
      workerTerminated += 1;
    },
    onResetStateAndDom: () => {
      domReset += 1;
    },
  });

  const ticket = lc.beginOperation('proof');
  const secretBuf = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  lc.registerSensitiveBuffer(secretBuf);
  lc.registerObjectUrl('blob:synthetic-test');
  let lateTimerRan = false;
  lc.scheduleTimer(() => {
    lateTimerRan = true;
  }, 10);

  lc.wipeAll();

  assert.equal(workerTerminated, 1);
  assert.equal(domReset, 1);
  assert.equal(ticket.signal.aborted, true);
  assert.equal(ticket.isCurrent(), false);
  assert.deepEqual([...secretBuf], [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(lc.activeOperationCount(), 0);
  assert.equal(lc.trackedBufferCount(), 0);
  assert.equal(lc.trackedObjectUrlCount(), 0);
  assert.equal(lateTimerRan, false);
});

test('T59: stylesheet enforces 360px reflow, overflow-x clip, focus-visible, and reduced-motion', () => {
  const css = readFileSync(join(repoRoot, 'src/styles.css'), 'utf8');
  assert.match(css, /overflow-x:\s*clip/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /@media\s*\(max-width:\s*520px\)/);
});

test('T60: mixed scenario flag strips actionable live marker and replay restores public example only', () => {
  const scenario = evaluateSnapshotComparison({
    quote: REPLAY_SNAPSHOT.quotes[10],
    observation: REPLAY_RATE_OBSERVATIONS[0]!,
    mode: 'live',
    hasMixedManualInput: true,
  });
  assert.equal(scenario.ok, true);
  if (scenario.ok) {
    assert.equal(scenario.mode, 'scenario');
    assert.equal(scenario.actionable, false);
  }
  assert.equal(REPLAY_SNAPSHOT.source, 'replay');
  assert.equal(REPLAY_SNAPSHOT.blockNumber, 140_008_501n);
});

// === Blind G3 R1 Regression Tests (Findings 01–12) ===

test('R01 (Finding 01): SessionLifecycle wipeGen/opId & createReviewerCopy abort zeroes temp salts', async () => {
  const lc = new SessionLifecycle({
    onTerminateWorker: () => {},
    onResetStateAndDom: () => {},
  });
  const t1 = lc.beginOperation('reviewer-save');
  const t2 = lc.beginOperation('reviewer-verify');
  assert.notEqual(t1.opId, t2.opId);
  assert.equal(t1.wipeGen, lc.getWipeGeneration());

  const salts = Array.from({ length: 8 }, (_, i) => new Uint8Array(32).fill(i + 1));
  const abortCtrl = new AbortController();
  abortCtrl.abort(new DOMException('Cleared', 'AbortError'));
  await assert.rejects(
    () =>
      createReviewerCopy({
        fields: {
          ...reviewerModel, route: 'r',
          block: 'b',
          reference: 'ref',
          quantity: '10',
          fee: '1',
          buffer: '1',
          delta: '1',
        },
        disclose: ['route', 'block'],
        signal: abortCtrl.signal,
      }),
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError'
  );

  // Verify wipeAll bumps wipeGeneration and invalidates all channel tickets
  lc.wipeAll();
  assert.equal(t1.isCurrent(), false);
  assert.equal(t2.isCurrent(), false);
  assert.equal(lc.getWipeGeneration(), t1.wipeGen + 1);
  // Caller-owned buffers registered with lifecycle are zeroed on wipe
  for (const s of salts) lc.registerSensitiveBuffer(s);
  lc.wipeAll();
  for (const s of salts) {
    assert.equal(s.every((b) => b === 0), true);
  }
});

test('R02 (Finding 02): cancelOperation aborts proof and verifier channels independently without starting new ops', () => {
  const lc = new SessionLifecycle({
    onTerminateWorker: () => {},
    onResetStateAndDom: () => {},
  });
  const proofT = lc.beginOperation('proof');
  const verifyT = lc.beginOperation('verifier');
  assert.equal(proofT.isCurrent(), true);
  assert.equal(verifyT.isCurrent(), true);

  lc.cancelOperation('proof');
  lc.cancelOperation('verifier');

  assert.equal(proofT.signal.aborted, true);
  assert.equal(proofT.isCurrent(), false);
  assert.equal(verifyT.signal.aborted, true);
  assert.equal(verifyT.isCurrent(), false);
  assert.equal(lc.activeOperationCount(), 0);
  lc.stopIdleTimer();
});

test('R03 (Finding 03): abort during delayed response.json aborts internal signal and starts zero follow-up RPCs', async () => {
  // 3a: pre-aborted signal never invokes fetcher
  const preAborted = new AbortController();
  preAborted.abort(new DOMException('Already aborted', 'AbortError'));
  let preCalls = 0;
  await assert.rejects(
    () =>
      fetchWithSingleRetry(async () => {
        preCalls += 1;
        return new Response('ok', { status: 200 });
      }, preAborted.signal),
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError'
  );
  assert.equal(preCalls, 0);

  // 3b: eth_chainId resolves headers, delays json(); Clear aborts before json resolves -> 0 follow-up RPCs
  const outer = new AbortController();
  const seenMethods: string[] = [];
  const seenSignals: AbortSignal[] = [];
  let releaseJson!: (val: unknown) => void;

  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
    seenMethods.push(parsed.method ?? 'unknown');
    if (init?.signal) seenSignals.push(init.signal);
    return {
      ok: true,
      status: 200,
      json: () =>
        new Promise((res) => {
          releaseJson = res;
        }),
    } as unknown as Response;
  }) as typeof fetch;

  const promise = fetchLivePublicSnapshot({ signal: outer.signal, fetchImpl: mockFetch });
  // Wait for eth_chainId headers to resolve and enter response.json()
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(seenMethods, ['eth_chainId']);

  // Trigger Clear while body parsing is pending
  outer.abort(new DOMException('Session cleared', 'AbortError'));
  assert.equal(seenSignals[0]?.aborted, true, 'Internal abort signal must stay linked through response.json()');

  // Release delayed JSON after Clear
  releaseJson({ jsonrpc: '2.0', id: 1, result: '0x38' });

  await assert.rejects(
    () => promise,
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError'
  );
  assert.deepEqual(seenMethods, ['eth_chainId'], 'Zero follow-up RPCs allowed after Clear');
});

test('R04 (Finding 04): slip preview, inference warnings, and disclosed fields share one selected list', () => {
  const fields = {
    ...reviewerModel, route: 'BNB Chain (56) · ppUSDT to BNB (pre-swap USDT)',
    block: '140008501 · 0xa3e5',
    reference: 'id=2 · 2026-09-04T19:24:03.000Z · rate=1000011092667063436',
    quantity: '10000000000000000000',
    fee: '56901985092668563',
    buffer: '30000000000000000',
    delta: '-25425499407783572',
  };

  const defaultSlip = buildReviewerSlipPreview({
    selected: ['route', 'block'],
    fields,
    blockNumber: 140_008_501n,
  });
  assert.equal(defaultSlip.caption, 'Route and block only');
  assert.equal(defaultSlip.excludedNote, 'Amount excluded from this copy');
  assert.equal(defaultSlip.includesNumeric, false);

  const withQtySlip = buildReviewerSlipPreview({
    selected: ['route', 'block', 'quantity'],
    fields,
    blockNumber: 140_008_501n,
  });
  assert.notEqual(withQtySlip.caption, 'Route and block only');
  assert.equal(withQtySlip.includesNumeric, true);
  assert.equal(withQtySlip.excludedNote.includes('Amount excluded'), false);
  assert.equal(
    withQtySlip.lines.some(
      (l) =>
        l.key === 'quantity' &&
        l.value === '10 ppUSDT' &&
        l.atomicValue === '10000000000000000000 ppUSDT-atomic'
    ),
    true
  );

  // Reference-only addition must NOT keep default "Route and block only" warning, but still excludes numeric amount
  const refRisks = describeInferenceRisks(['route', 'block', 'reference']).join(' ');
  assert.equal(refRisks.includes('Route and block only'), false);
  assert.match(refRisks, /Reference observation ID/);
  const refSlip = buildReviewerSlipPreview({
    selected: ['route', 'block', 'reference'],
    fields,
    blockNumber: 140_008_501n,
  });
  assert.equal(refSlip.excludedNote, 'Amount excluded from this copy');
});

test('R05 (Finding 05): single snapshot derivation holds verdict/Save on ASP or capability mismatch and labels expired live blocks honestly', () => {
  const now = 1_700_000_100_000;
  const liveFresh = {
    ...REPLAY_SNAPSHOT,
    source: 'live' as const,
    blockNumber: 140_016_701n,
    observedAtMs: now - 5_000,
  };

  const freshPres = deriveSnapshotPresentation({ snapshot: liveFresh, nowMs: now });
  assert.equal(freshPres.status, 'live');
  assert.equal(freshPres.verdictLocked, false);
  assert.equal(freshPres.canSaveReviewerCopy, true);
  assert.equal(freshPres.headerSuffix, 'Live block 140016701');

  // ASP mismatch locks verdict & Save and never displays Live or Dec 18 replay
  const aspMismatch = deriveSnapshotPresentation({
    snapshot: { ...liveFresh, aspRootsMatch: false },
    nowMs: now,
  });
  assert.equal(aspMismatch.status, 'held');
  assert.equal(aspMismatch.verdictLocked, true);
  assert.equal(aspMismatch.canSaveReviewerCopy, false);
  assert.equal(aspMismatch.headerSuffix.includes('Live'), false);
  assert.equal(aspMismatch.headerSuffix.includes('Dec 18 replay'), false);

  // !allowSwapVerdict (approvedZaps=false or ppUsdtEnabled=false) locks verdict & Save
  const zapUnapproved = deriveSnapshotPresentation({
    snapshot: { ...liveFresh, zapApproved: false },
    nowMs: now,
  });
  assert.equal(zapUnapproved.verdictLocked, true);
  assert.equal(zapUnapproved.canSaveReviewerCopy, false);

  const assetDisabled = deriveSnapshotPresentation({
    snapshot: { ...liveFresh, ppUsdtEnabled: false },
    nowMs: now,
  });
  assert.equal(assetDisabled.verdictLocked, true);
  assert.equal(assetDisabled.canSaveReviewerCopy, false);

  // Expired >60s live block NEVER labeled "Dec 18 replay" or "Live"
  const expiredPres = deriveSnapshotPresentation({
    snapshot: { ...liveFresh, blockNumber: 140_016_409n, observedAtMs: now - 65_000 },
    nowMs: now,
  });
  assert.equal(expiredPres.status, 'expired');
  assert.equal(expiredPres.headerSuffix, 'Expired observation · block 140016409');
  assert.equal(expiredPres.headerSuffix.includes('Dec 18 replay'), false);
  assert.equal(expiredPres.headerSuffix.includes('Live'), false);
  assert.equal(expiredPres.comparisonMode, 'scenario');
});

test('R06 (Finding 06): maxRelayFee 0n is unlimited and positive cap enforces F <= maxRelayFee before quoteWithdraw', async () => {
  // 0n = unlimited per SDK
  const unlimited = computeNetShares(10n * UNIT, 5n * UNIT, 0n);
  assert.equal(unlimited.ok, true);

  // Positive cap rejects Q=10, F=5, max=1 ppUSDT
  const capped = computeNetShares(10n * UNIT, 5n * UNIT, 1n * UNIT);
  assert.equal(capped.ok, false);
  if (!capped.ok) assert.equal(capped.reasonCode, 'RELAY_FEE_EXCEEDS_MAX');

  // Verify live fetch path enforces maxRelayFee BEFORE quoteWithdraw(afterRelayShares / netShares)
  const entryAbi = parseAbi([
    'function poolVault() view returns (address)',
    'function assets(address) view returns (bool enabled, uint256 minAmount, uint256 vettingFeeBPS, uint256 maxRelayFee)',
  ]);
  const routerAbi = parseAbi([
    'function VAULT() view returns (address)',
    'function UNDERLYING() view returns (address)',
    'function A_TOKEN() view returns (address)',
    'function ZAP() view returns (address)',
    'function quote(uint256 shares) view returns (uint256 underlyingNeeded)',
    'function quoteWithdraw(uint256 shares) view returns (uint256 underlyingOut)',
  ]);
  const quoteWithdrawAmounts: bigint[] = [];

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const jsonResp = (data: unknown) =>
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    if (url.includes('/public-key')) return jsonResp({ publicKey: REPLAY_SNAPSHOT.aspPublicKey });
    if (url.includes('/global/public/entrypoints')) {
      return jsonResp({
        pools: [
          {
            poolId: '3',
            chainId: '56',
            entrypoint: CONTRACTS.entrypoint,
            poolVault: CONTRACTS.poolVault,
            keystore: CONTRACTS.keystore,
          },
        ],
      });
    }
    if (url.includes('/association-set/root')) return jsonResp({ root: REPLAY_SNAPSHOT.aspRoot });
    if (url.includes('/ppusdc-rate-history')) {
      return jsonResp({
        ppUsdcAddress: CONTRACTS.ppUSDT,
        lastSyncedId: 2,
        snapshots: [
          {
            id: '2',
            exchangeRate: REPLAY_RATE_OBSERVATIONS[0]!.exchangeRate.toString(),
            shareDecimals: 18,
            assetDecimals: 18,
            feeBps: 2000,
            observationBlock: '119974051',
            observationTimestamp: '2026-09-04T19:24:03.000Z',
          },
        ],
      });
    }
    if (url.includes('/v1/details/evm/56')) {
      return jsonResp({
        id: 56,
        name: 'BNB Smart Chain',
        type: 'evm',
        relayerAddress: CONTRACTS.exampleRecipient,
        contracts: {
          entrypoint: CONTRACTS.entrypoint,
          poolVault: CONTRACTS.poolVault,
          relay: CONTRACTS.privacyPoolRelay,
          relaySwaps: CONTRACTS.relaySwaps,
        },
        swapsSupported: true,
        processors: [CONTRACTS.ppRouter],
        assets: [{ address: CONTRACTS.ppUSDT, ticker: 'ppUSDT' }],
        yield: [
          {
            router: CONTRACTS.ppRouter,
            zap: CONTRACTS.zap,
            ppToken: CONTRACTS.ppUSDT,
            ppDecimals: 18,
            underlying: CONTRACTS.usdt,
            underlyingSymbol: 'USDT',
            underlyingDecimals: 18,
          },
        ],
      });
    }
    if (url.includes('/v1/quote')) {
      // Return F = 5 ppUSDT > maxRelayFee (1 ppUSDT)
      return jsonResp({
        feeAmount: (5n * UNIT).toString(),
        txCost: '2650000',
        gasPrice: '50000000',
      });
    }

    // JSON-RPC
    const rpc = JSON.parse(String(init?.body ?? '{}')) as {
      id: number;
      method: string;
      params: unknown[];
    };
    const okRpc = (result: unknown) => jsonResp({ jsonrpc: '2.0', id: rpc.id, result });
    if (rpc.method === 'eth_chainId') return okRpc('0x38');
    if (rpc.method === 'eth_getBlockByNumber') {
      return okRpc({
        number: '0x8585cc5',
        hash: REPLAY_SNAPSHOT.blockHash,
        timestamp: '0x69438f7d',
      });
    }
    if (rpc.method === 'eth_getCode') return okRpc('0x60806040');
    if (rpc.method === 'eth_call') {
      const callObj = rpc.params[0] as { to: string; data: `0x${string}` };
      const to = callObj.to.toLowerCase();
      const sel = callObj.data.slice(0, 10).toLowerCase();

      if (to === CONTRACTS.poolVault.toLowerCase()) {
        if (sel === '0x5c975abb') return okRpc(encodeAbiParameters([{ type: 'bool' }], [false])); // paused
        if (sel === '0x26120c88') return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.observedDepositVerifier])); // depositVerifier
        if (sel === '0x66f5954b' || sel === '0x7e4e0d86' || sel === '0x3b81693b') {
          return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.aspRegistry]));
        }
        // Fallback decode by selector
        const pvAbi = parseAbi([
          'function paused() view returns (bool)',
          'function depositVerifier() view returns (address)',
          'function aspRegistry() view returns (address)',
          'function keystore() view returns (address)',
        ]);
        const dec = decodeFunctionData({ abi: pvAbi, data: callObj.data });
        if (dec.functionName === 'aspRegistry') {
          return okRpc(encodeFunctionResult({ abi: pvAbi, functionName: 'aspRegistry', result: CONTRACTS.aspRegistry }));
        }
        if (dec.functionName === 'keystore') {
          return okRpc(encodeFunctionResult({ abi: pvAbi, functionName: 'keystore', result: CONTRACTS.keystore }));
        }
      }
      if (to === CONTRACTS.entrypoint.toLowerCase()) {
        const dec = decodeFunctionData({ abi: entryAbi, data: callObj.data });
        if (dec.functionName === 'poolVault') {
          return okRpc(encodeFunctionResult({ abi: entryAbi, functionName: 'poolVault', result: CONTRACTS.poolVault }));
        }
        if (dec.functionName === 'assets') {
          const asset = String(dec.args[0]).toLowerCase();
          const isPpUsdt = asset === CONTRACTS.ppUSDT.toLowerCase();
          return okRpc(
            encodeFunctionResult({
              abi: entryAbi,
              functionName: 'assets',
              // maxRelayFee = 1 ppUSDT for ppUSDT
              result: isPpUsdt ? [true, 10n * UNIT, 0n, 1n * UNIT] : [false, 0n, 0n, 0n],
            })
          );
        }
      }
      if (to === CONTRACTS.aspRegistry.toLowerCase()) {
        return okRpc(encodeAbiParameters([{ type: 'uint256' }], [BigInt(REPLAY_SNAPSHOT.registryRoot)]));
      }
      if (to === CONTRACTS.ppRouter.toLowerCase()) {
        const dec = decodeFunctionData({ abi: routerAbi, data: callObj.data });
        if (dec.functionName === 'VAULT') return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.ppUSDT]));
        if (dec.functionName === 'UNDERLYING') return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.usdt]));
        if (dec.functionName === 'A_TOKEN') return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.aBnbUSDT]));
        if (dec.functionName === 'ZAP') return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.zap]));
        if (dec.functionName === 'quote') {
          return okRpc(
            encodeAbiParameters(
              [{ type: 'uint256' }, { type: 'uint256' }],
              [dec.args[0], dec.args[0]]
            )
          );
        }
        if (dec.functionName === 'quoteWithdraw') {
          quoteWithdrawAmounts.push(dec.args[0]);
          return okRpc(encodeAbiParameters([{ type: 'uint256' }], [dec.args[0]]));
        }
      }
      if (to === CONTRACTS.ppUSDT.toLowerCase()) {
        const ppAbi = parseAbi([
          'function paused() view returns (bool)',
          'function decimals() view returns (uint8)',
          'function exchangeRate() view returns (uint256)',
        ]);
        const dec = decodeFunctionData({ abi: ppAbi, data: callObj.data });
        if (dec.functionName === 'paused') return okRpc(encodeAbiParameters([{ type: 'bool' }], [false]));
        if (dec.functionName === 'decimals') return okRpc(encodeAbiParameters([{ type: 'uint8' }], [18]));
        if (dec.functionName === 'exchangeRate') {
          return okRpc(encodeAbiParameters([{ type: 'uint256' }], [REPLAY_SNAPSHOT.currentExchangeRate]));
        }
      }
      if (to === CONTRACTS.relaySwaps.toLowerCase()) {
        return okRpc(encodeAbiParameters([{ type: 'bool' }], [true]));
      }
      if (to === CONTRACTS.aavePool.toLowerCase()) {
        const aaveAbi = parseAbi([
          'function getReserveData(address asset) view returns (uint256, uint128, uint128, uint128, uint128, uint128, uint40, uint16, address, address, address, address, uint128, uint128, uint128)',
        ]);
        return okRpc(
          encodeFunctionResult({
            abi: aaveAbi,
            functionName: 'getReserveData',
            result: [
              0n,
              0n,
              14_764_503_506_427_307_790_526_560n,
              0n,
              0n,
              0n,
              0,
              0,
              CONTRACTS.aBnbUSDT,
              CONTRACTS.usdt,
              CONTRACTS.usdt,
              CONTRACTS.usdt,
              0n,
              0n,
              0n,
            ],
          })
        );
      }
    }
    throw new Error(`Unexpected mock request: ${url}`);
  }) as typeof fetch;

  await assert.rejects(
    () => fetchLivePublicSnapshot({ fetchImpl: mockFetch }),
    /exceeds configured maximum allowance/i
  );
  // Only gross quoteWithdraw(10n*UNIT) / quoteWithdraw(100n*UNIT) may have run in parallel with getSwapQuote;
  // net/afterRelay quoteWithdraw (< 10n * UNIT) MUST NOT have been called!
  assert.equal(
    quoteWithdrawAmounts.some((amt) => amt !== 10n * UNIT && amt !== 100n * UNIT),
    false,
    'quoteWithdraw for afterRelay/netShares must not run when F > maxRelayFee'
  );
});

test('R07 (Finding 07): buildable circuit source layout, GPL-3.0-or-later upstream credit, deployed notices, footer links, and non-overlapping headers', () => {
  const circuitsRoot = join(repoRoot, 'third_party/0xbow-circuits');
  const upstreamPkg = JSON.parse(readFileSync(join(circuitsRoot, 'package.json'), 'utf8')) as {
    license: string;
  };
  assert.equal(upstreamPkg.license, 'GPL-3.0-or-later');
  assert.equal(existsSync(join(circuitsRoot, 'deposit.circom')), true);
  assert.equal(existsSync(join(circuitsRoot, 'templates/Deposit.circom')), true);
  assert.equal(existsSync(join(circuitsRoot, 'circomlib/LICENSE')), true);

  // Verify every include from deposit.circom resolves transitively
  const visited = new Set<string>();
  const walkIncludes = (file: string) => {
    const abs = resolve(file);
    if (visited.has(abs)) return;
    assert.equal(existsSync(abs), true, `Missing circuit include ${abs}`);
    visited.add(abs);
    const src = readFileSync(abs, 'utf8');
    for (const m of src.matchAll(/include\s+"([^"]+)"/g)) {
      const inc = m[1]!;
      const rel = resolve(dirname(abs), inc);
      const lib = resolve(circuitsRoot, inc);
      walkIncludes(existsSync(rel) ? rel : lib);
    }
  };
  walkIncludes(join(circuitsRoot, 'deposit.circom'));
  assert.equal(visited.size, 9);

  // Deployed notices alongside binaries + footer links
  assert.equal(existsSync(join(repoRoot, 'public/circuits/deposit/LICENSE')), true);
  assert.equal(existsSync(join(repoRoot, 'public/circuits/deposit/THIRD-PARTY-NOTICES.md')), true);
  assert.equal(existsSync(join(repoRoot, 'public/circuits/deposit/PIN.md')), true);

  const notices = readFileSync(join(repoRoot, 'public/circuits/deposit/THIRD-PARTY-NOTICES.md'), 'utf8');
  assert.match(notices, /GPL-3\.0-or-later/);
  assert.match(notices, /GPL-3\.0-only/);
  assert.match(notices, /viem/);

  const html = readFileSync(join(repoRoot, 'index.html'), 'utf8');
  assert.match(html, /\.\/circuits\/deposit\/LICENSE/);
  assert.match(html, /\.\/circuits\/deposit\/THIRD-PARTY-NOTICES\.md/);
  assert.match(html, /\.\/circuits\/deposit\/PIN\.md/);
  assert.match(html, /https:\/\/github\.com\/janitestkr-collab\/foldfare-privacy-pools/);

  // Non-overlapping per-path _headers
  const headers = readFileSync(join(repoRoot, 'public/_headers'), 'utf8');
  assert.equal(/^\/\*\s*$/m.test(headers), false);
  assert.equal(/^\/circuits\/deposit\/\*\s*$/m.test(headers), false);
});

test('R09 (Finding 09): offline verifier strictly validates sibling side/parity, uniqueness, types, units, count, and keys', async () => {
  const fields = {
    ...reviewerModel, route: 'BNB Chain (56) · ppUSDT to BNB',
    block: '140008501 · 0xa3e5',
    reference: 'id=2',
    quantity: '10000000000000000000',
    fee: '56901985092668563',
    buffer: '30000000000000000',
    delta: '-25425499407783572',
  };
  const { payload } = await createReviewerCopy({ fields, disclose: ['route', 'block'] });
  assert.equal((await verifyReviewerCopy(payload, payload.root)).valid, true);

  // 1. Invalid sibling position string (the exact G3 R1 repro: 'right' -> 'invalid')
  const invalidPos = structuredClone(payload);
  (invalidPos.disclosedFields[0]!.siblings[0] as { position: string }).position = 'invalid';
  assert.equal((await verifyReviewerCopy(invalidPos, payload.root)).valid, false);

  // 2. Wrong parity ('left' for index 0 at level 0)
  const wrongParity = structuredClone(payload);
  (wrongParity.disclosedFields[0]!.siblings[0] as { position: string }).position = 'left';
  assert.equal((await verifyReviewerCopy(wrongParity, payload.root)).valid, false);

  // 3. Duplicate disclosed field
  const dupField = structuredClone(payload);
  (dupField.disclosedFields as unknown[]).push(structuredClone(payload.disclosedFields[0]!));
  (dupField as { omittedFieldCount: number }).omittedFieldCount = 7;
  assert.equal((await verifyReviewerCopy(dupField, payload.root)).valid, false);

  // 4. Unexpected extra top-level key
  const extraKey = { ...structuredClone(payload), injected: true };
  assert.equal((await verifyReviewerCopy(extraKey, payload.root)).valid, false);

  // 5. Wrong unit / type / omittedFieldCount
  const wrongUnit = structuredClone(payload);
  (wrongUnit.disclosedFields[0] as { unit: string }).unit = 'wrong-unit';
  assert.equal((await verifyReviewerCopy(wrongUnit, payload.root)).valid, false);

  const wrongOmitted = structuredClone(payload);
  (wrongOmitted as { omittedFieldCount: number }).omittedFieldCount = 99;
  assert.equal((await verifyReviewerCopy(wrongOmitted, payload.root)).valid, false);
});

test('R10 & R11 (Findings 10 & 11): mobile keeps Example · No funds move visible and reduced-motion sets 0ms transitions', () => {
  const css = readFileSync(join(repoRoot, 'src/styles.css'), 'utf8');
  // Mobile media query must not hide .meta-secondary
  assert.equal(/\.meta-secondary\s*\{\s*display:\s*none/m.test(css), false);
  // Fold buffer row transitions transform + opacity 260ms, and reduced-motion zeros it
  assert.match(css, /\.receipt-row\.is-buffer-row[\s\S]*opacity\s+260ms[\s\S]*transform\s+260ms/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*transition-duration:\s*0ms/);
});

test('R12 (Finding 12): checkDepositProofOnChain pins one hex block tag for depositVerifier() + both verifyProof eth_calls', async () => {
  const out = await getFixedProofOut();
  const formatted = {
    pA: [BigInt(out.formattedProof.pA[0]), BigInt(out.formattedProof.pA[1])] as const,
    pB: [
      [BigInt(out.formattedProof.pB[0][0]), BigInt(out.formattedProof.pB[0][1])] as const,
      [BigInt(out.formattedProof.pB[1][0]), BigInt(out.formattedProof.pB[1][1])] as const,
    ] as const,
    pC: [BigInt(out.formattedProof.pC[0]), BigInt(out.formattedProof.pC[1])] as const,
    pubSignals: [
      BigInt(out.formattedProof.pubSignals[0]),
      BigInt(out.formattedProof.pubSignals[1]),
      BigInt(out.formattedProof.pubSignals[2]),
      BigInt(out.formattedProof.pubSignals[3]),
    ] as const,
  };

  const newVerifier = '0x2222222222222222222222222222222222222222' as const;
  const pinnedTag = '0x8587b19' as const;
  const ethCalls: { to: string; data: string; blockTag: string }[] = [];

  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const rpc = JSON.parse(String(init?.body ?? '{}')) as {
      id: number;
      method: string;
      params: unknown[];
    };
    const okRpc = (result: unknown) =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    if (rpc.method === 'eth_blockNumber') return okRpc(pinnedTag);
    if (rpc.method === 'eth_call') {
      const [callObj, tag] = rpc.params as [{ to: string; data: string }, string];
      ethCalls.push({ to: callObj.to, data: callObj.data, blockTag: tag });
      if (callObj.to.toLowerCase() === CONTRACTS.poolVault.toLowerCase()) {
        return okRpc(encodeAbiParameters([{ type: 'address' }], [newVerifier]));
      }
      // First verifyProof = true, second (tampered) = false
      const isTampered = ethCalls.length === 3;
      return okRpc(encodeAbiParameters([{ type: 'bool' }], [!isTampered]));
    }
    throw new Error(`Unexpected RPC ${rpc.method}`);
  }) as typeof fetch;

  const res = await checkDepositProofOnChain({
    rpcUrl: 'https://example.invalid',
    verifierAddress: CONTRACTS.observedDepositVerifier,
    proof: formatted,
    fetchImpl: mockFetch,
  });

  assert.equal(res.blockTag, pinnedTag);
  assert.equal(res.blockNumber, BigInt(pinnedTag));
  assert.equal(res.verifierAddress.toLowerCase(), newVerifier.toLowerCase());
  assert.equal(res.verifierAddressChanged, true);
  assert.equal(res.validProofAccepted, true);
  assert.equal(res.tamperedValueAccepted, false);
  assert.equal(ethCalls.length, 3, 'Must execute depositVerifier() + 2 verifyProof eth_calls');
  assert.equal(
    ethCalls.every((c) => c.blockTag === pinnedTag),
    true,
    'depositVerifier() and both verifyProof eth_calls must share one pinned hex block tag'
  );
  assert.equal(ethCalls[0]!.to.toLowerCase(), CONTRACTS.poolVault.toLowerCase());
  assert.equal(ethCalls[1]!.to.toLowerCase(), newVerifier.toLowerCase());
  assert.equal(ethCalls[2]!.to.toLowerCase(), newVerifier.toLowerCase());

  // Also test callReadOnlyRpc timeout enforcement across body parsing (Finding 03)
  await assert.rejects(
    () =>
      callReadOnlyRpc({
        rpcUrl: 'https://example.invalid',
        method: 'eth_chainId',
        rpcParams: [],
        timeoutMs: 30,
        fetchImpl: (async () =>
          ({
            ok: true,
            status: 200,
            json: () => new Promise(() => {}),
          }) as unknown as Response) as typeof fetch,
      }),
    (err: unknown) => err instanceof DOMException && err.name === 'TimeoutError'
  );

  // Clean up BN254 curve worker pool if re-opened
  const curve = (globalThis as { curve_bn128?: { terminate?: () => Promise<void> } }).curve_bn128;
  if (curve?.terminate) {
    await curve.terminate();
  }
});

// === Blind G3 R2 Regression Tests (Findings A–G) ===

test('R2-A (Finding A): hidden reviewer slip clears children unconditionally on close and wipe', () => {
  const receiptSrc = readFileSync(join(repoRoot, 'src/ui/receipt.ts'), 'utf8');
  const clearIdx = receiptSrc.indexOf('refs.slipBand.replaceChildren();');
  const openIfIdx = receiptSrc.indexOf('if (vm.slipOpen)', clearIdx - 120);
  assert.ok(clearIdx > 0, 'receipt.ts must call refs.slipBand.replaceChildren()');
  assert.ok(
    openIfIdx > clearIdx,
    'refs.slipBand.replaceChildren() must run unconditionally BEFORE if (vm.slipOpen)'
  );

  const mainSrc = readFileSync(join(repoRoot, 'src/main.ts'), 'utf8');
  assert.match(mainSrc, /querySelectorAll\('\.reviewer-slip-band'\)[\s\S]*replaceChildren\(\)/);
});

test('R2-B (Finding B): slip formats 18-decimal human units separately from atomic JSON units and includes block hash in pre-save preview', () => {
  assert.equal(formatTrimmedExactUnits(100n * UNIT, 18), '100');
  assert.equal(formatTrimmedExactUnits(300_000_000_000_000_000n, 18), '0.3');
  assert.equal(formatTrimmedExactUnits(-25_425_499_407_783_572n, 18), '-0.025425499407783572');
  assert.equal(formatTrimmedExactUnits(0n, 18), '0');

  const fields = {
    ...reviewerModel, route: 'BNB Chain (56) · ppUSDT to BNB (pre-swap USDT)',
    block: `140008501 · ${REPLAY_SNAPSHOT.blockHash}`,
    reference: 'id=2 · 2026-09-04T19:24:03.000Z · rate=1000011092667063436',
    quantity: '100000000000000000000',
    fee: '56901985092668563',
    buffer: '300000000000000000',
    delta: '260954434873145637',
  };

  const preview = buildReviewerSlipPreview({
    selected: ['route', 'block', 'reference', 'quantity', 'fee', 'buffer', 'delta'],
    fields,
    blockNumber: 140_008_501n,
  });

  const byKey = new Map(preview.lines.map((l) => [l.key, l]));
  assert.equal(byKey.get('quantity')?.value, '100 ppUSDT');
  assert.equal(byKey.get('quantity')?.atomicValue, '100000000000000000000 ppUSDT-atomic');
  assert.equal(
    byKey.get('quantity')?.presaveValue,
    '100 ppUSDT (100000000000000000000 ppUSDT-atomic)'
  );
  assert.equal(byKey.get('fee')?.value, '0.056901985092668563 ppUSDT');
  assert.equal(byKey.get('fee')?.atomicValue, '56901985092668563 ppUSDT-atomic');
  assert.equal(byKey.get('buffer')?.value, '0.3 ppUSDT');
  assert.equal(byKey.get('buffer')?.atomicValue, '300000000000000000 ppUSDT-atomic');
  assert.equal(byKey.get('delta')?.value, '0.260954434873145637 USDT');
  assert.equal(byKey.get('delta')?.atomicValue, '260954434873145637 USDT-atomic');
  assert.equal(byKey.get('block')?.value, 'Block 140008501');
  assert.equal(
    byKey.get('block')?.presaveValue,
    `Block 140008501 · ${REPLAY_SNAPSHOT.blockHash}`
  );
});

test('R2-C (Finding C): cancelling refresh channel aborts delayed eth_chainId and leaves zero follow-up requests', async () => {
  const lc = new SessionLifecycle({
    onTerminateWorker: () => {},
    onResetStateAndDom: () => {},
  });
  const ticket = lc.beginOperation('refresh');
  const seenMethods: string[] = [];
  let releaseChainId!: (val: Response) => void;

  const mockFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
    seenMethods.push(parsed.method ?? 'unknown');
    return await new Promise<Response>((res, rej) => {
      init?.signal?.addEventListener(
        'abort',
        () => rej(new DOMException('Aborted', 'AbortError')),
        { once: true }
      );
      releaseChainId = res;
    });
  }) as typeof fetch;

  const pending = fetchLivePublicSnapshot({ signal: ticket.signal, fetchImpl: mockFetch });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(seenMethods, ['eth_chainId']);

  // Simulate Reset cancelling in-flight refresh
  lc.cancelOperation('refresh');
  assert.equal(ticket.signal.aborted, true);
  assert.equal(ticket.isCurrent(), false);
  releaseChainId(
    new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x38' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  );

  await assert.rejects(
    () => pending,
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError'
  );
  assert.deepEqual(seenMethods, ['eth_chainId']);
  lc.stopIdleTimer();

  // Verify main.ts wires cancelInFlightRefresh on both Reset and Undo
  const mainSrc = readFileSync(join(repoRoot, 'src/main.ts'), 'utf8');
  assert.match(mainSrc, /resetBtn\.addEventListener\('click'[\s\S]*cancelInFlightRefresh\(true\)/);
  assert.match(mainSrc, /undoBtn\.addEventListener\('click'[\s\S]*cancelInFlightRefresh\(false\)/);
});

test('R2-D (Finding D): deterministic same-origin corresponding-source.tar.gz, THIRD-PARTY-LICENSES.txt, footer links, and _headers', async () => {
  const tarPath = join(repoRoot, 'public/circuits/deposit/corresponding-source.tar.gz');
  const licPath = join(repoRoot, 'public/circuits/deposit/THIRD-PARTY-LICENSES.txt');
  assert.equal(existsSync(tarPath), true);
  assert.equal(existsSync(licPath), true);

  const tarBytes = readFileSync(tarPath);
  const actualSha = createHash('sha256').update(tarBytes).digest('hex');
  const expectedSha = '83b870e7de60190ac4159e3f13336ba8c2f018dd2052b77aae4a1c6303ae12ea';
  assert.equal(actualSha, expectedSha);

  // Verify gzip header has deterministic mtime=0 and Unix OS=3, and tar contains all 11 circuit source files
  assert.deepEqual([...tarBytes.subarray(4, 8)], [0, 0, 0, 0]);
  assert.equal(tarBytes[9], 3);
  const tarRaw = gunzipSync(tarBytes);
  const entries: string[] = [];
  let offset = 0;
  while (offset + 512 <= tarRaw.length) {
    const hdr = tarRaw.subarray(offset, offset + 512);
    if (hdr.every((b) => b === 0)) break;
    const name = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const uid = hdr.subarray(108, 116).toString('ascii').replace(/\0.*$/, '');
    const gid = hdr.subarray(116, 124).toString('ascii').replace(/\0.*$/, '');
    const mtime = hdr.subarray(136, 148).toString('ascii').replace(/\0.*$/, '');
    const size = parseInt(hdr.subarray(124, 136).toString('ascii').replace(/\0.*$/, ''), 8);
    assert.equal(uid, '0000000');
    assert.equal(gid, '0000000');
    assert.equal(mtime, '00000000000');
    entries.push(name);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  assert.equal(entries.length, 11);
  assert.equal(entries.includes('0xbow-circuits/deposit.circom'), true);
  assert.equal(entries.includes('0xbow-circuits/templates/Deposit.circom'), true);
  assert.equal(entries.includes('0xbow-circuits/package.json'), true);
  assert.equal(entries.includes('0xbow-circuits/circomlib/LICENSE'), true);

  // PIN.md & THIRD-PARTY-NOTICES.md record the exact SHA-256 and link THIRD-PARTY-LICENSES.txt
  for (const rel of [
    'third_party/0xbow-circuits/PIN.md',
    'public/circuits/deposit/PIN.md',
    'THIRD-PARTY-NOTICES.md',
    'public/circuits/deposit/THIRD-PARTY-NOTICES.md',
  ]) {
    const text = readFileSync(join(repoRoot, rel), 'utf8');
    assert.equal(text.includes(expectedSha), true, `${rel} must record corresponding-source.tar.gz SHA-256`);
    assert.equal(text.includes('THIRD-PARTY-LICENSES.txt'), true, `${rel} must reference THIRD-PARTY-LICENSES.txt`);
    assert.match(text, /Companion Release Repository \(published post-audit\)/i);
  }

  // THIRD-PARTY-LICENSES.txt contains required exact installed versions, copyrights, and verbatim texts
  const licTxt = readFileSync(licPath, 'utf8');
  for (const token of [
    'viem@2.45.3',
    'Copyright (c) 2023-present weth, LLC',
    'ox@0.12.1',
    'Copyright (c) 2023-present wevm',
    'ffjavascript@0.2.63',
    'ffjavascript@0.3.1',
    '@0xbow/privacy-pools-v2-sdk@1.1.0',
    'snarkjs@0.7.5',
    'circomlibjs@0.1.7',
    'buffer@6.0.3',
    'process@0.11.10',
    'events@3.3.0',
    'assert@2.1.0',
    '@noble/curves@2.0.1',
    '@scure/bip32@1.7.0',
    '@zk-kit/lean-imt@2.2.4',
    '@ethereumjs/rlp@10.1.3',
    'abitype@1.2.3',
    'zod@4.6.7',
    'Permission is hereby granted, free of charge',
    'GNU GENERAL PUBLIC LICENSE',
  ]) {
    assert.equal(licTxt.includes(token), true, `THIRD-PARTY-LICENSES.txt must include ${token}`);
  }

  // index.html & _headers
  const html = readFileSync(join(repoRoot, 'index.html'), 'utf8');
  assert.match(html, /\.\/circuits\/deposit\/corresponding-source\.tar\.gz/);
  assert.match(html, /\.\/circuits\/deposit\/THIRD-PARTY-LICENSES\.txt/);
  assert.match(html, /Companion Release Repo \(GitHub, post-audit\)/);

  const headers = readFileSync(join(repoRoot, 'public/_headers'), 'utf8');
  assert.match(headers, /^\/circuits\/deposit\/corresponding-source\.tar\.gz\r?\n\s+Content-Type:\s*application\/gzip/m);
  assert.match(headers, /^\/circuits\/deposit\/THIRD-PARTY-LICENSES\.txt\r?\n\s+Content-Type:\s*text\/plain;\s*charset=utf-8/m);
});

test('R2-E (Finding E): main.ts tracks auto-filled vs manual verifier inputs and clears auto-filled inputs on disclosure change', () => {
  const mainSrc = readFileSync(join(repoRoot, 'src/main.ts'), 'utf8');
  assert.match(mainSrc, /verifyInputAutoFilled:\s*boolean/);
  assert.match(mainSrc, /state\.verifyInputAutoFilled\s*=\s*true;/);
  assert.match(mainSrc, /state\.verifyInputAutoFilled\s*=\s*false;/);
  assert.match(
    mainSrc,
    /if\s*\(state\.verifyInputAutoFilled\)\s*\{[\s\S]*state\.verifyInputJson\s*=\s*'';[\s\S]*state\.verifyExpectedRoot\s*=\s*'';[\s\S]*state\.verifyResult\s*=\s*null;/
  );
});

test('R2-F (Finding F): empty sanitized rate-history snapshots reject cleanly before indexing [0].id', async () => {
  const entryAbi = parseAbi([
    'function poolVault() view returns (address)',
    'function assets(address) view returns (bool enabled, uint256 minAmount, uint256 vettingFeeBPS, uint256 maxRelayFee)',
  ]);
  const routerAbi = parseAbi([
    'function VAULT() view returns (address)',
    'function UNDERLYING() view returns (address)',
    'function A_TOKEN() view returns (address)',
    'function ZAP() view returns (address)',
    'function quote(uint256 shares) view returns (uint256 underlyingNeeded)',
    'function quoteWithdraw(uint256 shares) view returns (uint256 underlyingOut)',
  ]);

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const jsonResp = (data: unknown) =>
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    if (url.includes('/public-key')) return jsonResp({ publicKey: REPLAY_SNAPSHOT.aspPublicKey });
    if (url.includes('/global/public/entrypoints')) {
      return jsonResp({
        pools: [
          {
            poolId: '3',
            chainId: '56',
            entrypoint: CONTRACTS.entrypoint,
            poolVault: CONTRACTS.poolVault,
            keystore: CONTRACTS.keystore,
          },
        ],
      });
    }
    if (url.includes('/association-set/root')) return jsonResp({ root: REPLAY_SNAPSHOT.aspRoot });
    if (url.includes('/ppusdc-rate-history')) {
      // Exact Finding F repro: empty snapshots array
      return jsonResp({
        ppUsdcAddress: CONTRACTS.ppUSDT,
        lastSyncedId: 0,
        snapshots: [],
      });
    }
    if (url.includes('/v1/details/evm/56')) {
      return jsonResp({
        id: 56,
        name: 'BNB Smart Chain',
        type: 'evm',
        relayerAddress: CONTRACTS.exampleRecipient,
        contracts: {
          entrypoint: CONTRACTS.entrypoint,
          poolVault: CONTRACTS.poolVault,
          relay: CONTRACTS.privacyPoolRelay,
          relaySwaps: CONTRACTS.relaySwaps,
        },
        swapsSupported: true,
        processors: [CONTRACTS.ppRouter],
        assets: [{ address: CONTRACTS.ppUSDT, ticker: 'ppUSDT' }],
        yield: [
          {
            router: CONTRACTS.ppRouter,
            zap: CONTRACTS.zap,
            ppToken: CONTRACTS.ppUSDT,
            ppDecimals: 18,
            underlying: CONTRACTS.usdt,
            underlyingSymbol: 'USDT',
            underlyingDecimals: 18,
          },
        ],
      });
    }
    if (url.includes('/v1/quote')) {
      return jsonResp({
        feeAmount: '56901985092668563',
        txCost: '2650000',
        gasPrice: '50000000',
      });
    }

    const rpc = JSON.parse(String(init?.body ?? '{}')) as {
      id: number;
      method: string;
      params: unknown[];
    };
    const okRpc = (result: unknown) => jsonResp({ jsonrpc: '2.0', id: rpc.id, result });
    if (rpc.method === 'eth_chainId') return okRpc('0x38');
    if (rpc.method === 'eth_getBlockByNumber') {
      return okRpc({
        number: '0x8585cc5',
        hash: REPLAY_SNAPSHOT.blockHash,
        timestamp: '0x69438f7d',
      });
    }
    if (rpc.method === 'eth_getCode') return okRpc('0x60806040');
    if (rpc.method === 'eth_call') {
      const callObj = rpc.params[0] as { to: string; data: `0x${string}` };
      const to = callObj.to.toLowerCase();
      if (to === CONTRACTS.poolVault.toLowerCase()) {
        const pvAbi = parseAbi([
          'function paused() view returns (bool)',
          'function depositVerifier() view returns (address)',
          'function aspRegistry() view returns (address)',
          'function keystore() view returns (address)',
        ]);
        const dec = decodeFunctionData({ abi: pvAbi, data: callObj.data });
        if (dec.functionName === 'paused') return okRpc(encodeAbiParameters([{ type: 'bool' }], [false]));
        if (dec.functionName === 'depositVerifier') {
          return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.observedDepositVerifier]));
        }
        if (dec.functionName === 'aspRegistry') {
          return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.aspRegistry]));
        }
        if (dec.functionName === 'keystore') {
          return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.keystore]));
        }
      }
      if (to === CONTRACTS.entrypoint.toLowerCase()) {
        const dec = decodeFunctionData({ abi: entryAbi, data: callObj.data });
        if (dec.functionName === 'poolVault') {
          return okRpc(encodeFunctionResult({ abi: entryAbi, functionName: 'poolVault', result: CONTRACTS.poolVault }));
        }
        if (dec.functionName === 'assets') {
          const isPpUsdt = String(dec.args[0]).toLowerCase() === CONTRACTS.ppUSDT.toLowerCase();
          return okRpc(
            encodeFunctionResult({
              abi: entryAbi,
              functionName: 'assets',
              result: isPpUsdt ? [true, 10n * UNIT, 0n, 1200n * UNIT] : [false, 0n, 0n, 0n],
            })
          );
        }
      }
      if (to === CONTRACTS.aspRegistry.toLowerCase()) {
        return okRpc(encodeAbiParameters([{ type: 'uint256' }], [BigInt(REPLAY_SNAPSHOT.registryRoot)]));
      }
      if (to === CONTRACTS.ppRouter.toLowerCase()) {
        const dec = decodeFunctionData({ abi: routerAbi, data: callObj.data });
        if (dec.functionName === 'VAULT') return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.ppUSDT]));
        if (dec.functionName === 'UNDERLYING') return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.usdt]));
        if (dec.functionName === 'A_TOKEN') return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.aBnbUSDT]));
        if (dec.functionName === 'ZAP') return okRpc(encodeAbiParameters([{ type: 'address' }], [CONTRACTS.zap]));
        if (dec.functionName === 'quote') {
          return okRpc(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [dec.args[0], dec.args[0]]));
        }
        if (dec.functionName === 'quoteWithdraw') {
          return okRpc(encodeAbiParameters([{ type: 'uint256' }], [dec.args[0]]));
        }
      }
      if (to === CONTRACTS.ppUSDT.toLowerCase()) {
        const ppAbi = parseAbi([
          'function paused() view returns (bool)',
          'function decimals() view returns (uint8)',
          'function exchangeRate() view returns (uint256)',
        ]);
        const dec = decodeFunctionData({ abi: ppAbi, data: callObj.data });
        if (dec.functionName === 'paused') return okRpc(encodeAbiParameters([{ type: 'bool' }], [false]));
        if (dec.functionName === 'decimals') return okRpc(encodeAbiParameters([{ type: 'uint8' }], [18]));
        if (dec.functionName === 'exchangeRate') {
          return okRpc(encodeAbiParameters([{ type: 'uint256' }], [REPLAY_SNAPSHOT.currentExchangeRate]));
        }
      }
      if (to === CONTRACTS.relaySwaps.toLowerCase()) {
        return okRpc(encodeAbiParameters([{ type: 'bool' }], [true]));
      }
      if (to === CONTRACTS.aavePool.toLowerCase()) {
        const aaveAbi = parseAbi([
          'function getReserveData(address asset) view returns (uint256, uint128, uint128, uint128, uint128, uint128, uint40, uint16, address, address, address, address, uint128, uint128, uint128)',
        ]);
        return okRpc(
          encodeFunctionResult({
            abi: aaveAbi,
            functionName: 'getReserveData',
            result: [
              0n,
              0n,
              14_764_503_506_427_307_790_526_560n,
              0n,
              0n,
              0n,
              0,
              0,
              CONTRACTS.aBnbUSDT,
              CONTRACTS.usdt,
              CONTRACTS.usdt,
              CONTRACTS.usdt,
              0n,
              0n,
              0n,
            ],
          })
        );
      }
    }
    throw new Error(`Unexpected mock request: ${url}`);
  }) as typeof fetch;

  await assert.rejects(
    () => fetchLivePublicSnapshot({ fetchImpl: mockFetch }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /no usable historical reference observations/i);
      assert.equal(err.message.includes('Cannot read properties of undefined'), false);
      return true;
    }
  );
});

test('R2-G (Finding G): desktop receipt restores max-width 440px', () => {
  const css = readFileSync(join(repoRoot, 'src/styles.css'), 'utf8');
  assert.match(css, /--receipt-max:\s*440px;/);
});

// Restore original fetch on test module exit
test.after(() => {
  globalThis.fetch = originalFetch;
});
