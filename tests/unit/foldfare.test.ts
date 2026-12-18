import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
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
  evaluateAspRootSync,
  fetchWithSingleRetry,
  isQuoteFresh,
  resolveSwapFeeFromQuoteOnly,
  sanitizeRateHistory,
  validateSwapQuoteRequest,
  verifyUnsignedYieldPreview,
} from '../../src/domain/guards.ts';
import { SessionLifecycle } from '../../src/domain/lifecycle.ts';
import {
  DEFAULT_DISCLOSED_FIELDS,
  createReviewerCopy,
  verifyReviewerCopy,
} from '../../src/domain/reviewer-copy.ts';
import {
  CircuitIntegrityError,
  createVerifiedMemoryArtifacts,
  verifyAllDepositArtifacts,
} from '../../src/services/circuit-integrity.ts';
import { generateAndVerifySampleDepositProof } from '../../src/services/deposit-proof.ts';
import { deriveStealthReceivePreview } from '../../src/services/stealth-preview.ts';
import { doubleFlipG2 } from '../../src/services/verifier-rpc.ts';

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

let cachedFixedProofOut: Awaited<ReturnType<typeof generateAndVerifySampleDepositProof>> | null =
  null;

async function getFixedProofOut() {
  if (!cachedFixedProofOut) {
    const verified = await verifyAllDepositArtifacts(loadRealCircuitBytes());
    cachedFixedProofOut = await generateAndVerifySampleDepositProof({
      verifiedArtifacts: verified,
      shareAmount: 10,
      mode: 'fixed-vector',
      quoteUnderlyingNeeded: REPLAY_SNAPSHOT.quotes[10].quoteUnderlyingNeeded,
    });
  }
  return cachedFixedProofOut;
}

test('T48: fixed vector matches commitment, 4 public signals, local verifyDeposit=true, and unsigned yield round-trip', async () => {
  const out = await getFixedProofOut();
  assert.equal(out.commitment.toLowerCase(), FIXED_DEPOSIT_VECTOR.expectedCommitment.toLowerCase());
  assert.equal(out.publicSignals.length, 4);
  assert.equal(out.localVerified, true);
  assert.ok(out.unsignedYieldSummary !== null);
  assert.equal(out.unsignedYieldSummary.verifiedRoundTrip, true);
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

test('T54: identical public fields with different random salts produce different Merkle roots', async () => {
  const fields = {
    route: 'BNB Chain (56) · ppUSDT to BNB',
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
    route: 'BNB Chain (56) · ppUSDT to BNB',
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
    route: 'BNB Chain (56) · ppUSDT to BNB',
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

// Restore original fetch on test module exit
test.after(() => {
  globalThis.fetch = originalFetch;
});
