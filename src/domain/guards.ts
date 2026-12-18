import type { ComparisonMode } from './comparison.ts';
import {
  BNB_CHAIN_ID,
  CONTRACTS,
  FRESHNESS_WINDOW_MS,
  POOL_ID,
  RATE_HISTORY_PAGE_LIMIT,
  type PublicDataSnapshot,
  type RateObservation,
} from './constants.ts';

export interface GuardResult {
  readonly ok: boolean;
  readonly code: string;
  readonly message: string;
}

const ok = (code = 'OK', message = 'Verified'): GuardResult => ({
  ok: true,
  code,
  message,
});

const fail = (code: string, message: string): GuardResult => ({
  ok: false,
  code,
  message,
});

export function sameAddress(a: string | undefined | null, b: string | undefined | null): boolean {
  if (!a || !b) return false;
  return a.toLowerCase() === b.toLowerCase();
}

export function assertChain56(chainId: number): GuardResult {
  if (chainId !== BNB_CHAIN_ID) {
    return fail(
      'WRONG_CHAIN',
      `Chain ${chainId} is not BNB Chain mainnet (${BNB_CHAIN_ID}); live display blocked.`
    );
  }
  return ok();
}

export function assertPoolIdentity(params: {
  chainId: number;
  poolId: number;
  entrypoint: string;
}): GuardResult {
  const chainCheck = assertChain56(params.chainId);
  if (!chainCheck.ok) return chainCheck;
  if (params.poolId !== POOL_ID) {
    return fail(
      'POOL_ID_MISMATCH',
      `Pool ID ${params.poolId} does not match pinned BNB pool ${POOL_ID}.`
    );
  }
  if (!sameAddress(params.entrypoint, CONTRACTS.entrypoint)) {
    return fail(
      'ENTRYPOINT_MISMATCH',
      `Entrypoint ${params.entrypoint} does not match pinned Entrypoint.`
    );
  }
  return ok();
}

export function assertNonEmptyBytecode(label: string, bytecode: string | undefined): GuardResult {
  if (!bytecode || bytecode === '0x' || bytecode.length < 4) {
    return fail('EMPTY_BYTECODE', `${label} has empty bytecode on chain 56.`);
  }
  return ok();
}

export function assertRouterWiring(params: {
  vault: string;
  underlying: string;
  aToken: string;
  zap: string;
}): GuardResult {
  if (!sameAddress(params.vault, CONTRACTS.ppUSDT)) {
    return fail('ROUTER_VAULT_MISMATCH', 'PPRouter.VAULT does not match ppUSDT.');
  }
  if (!sameAddress(params.underlying, CONTRACTS.usdt)) {
    return fail('ROUTER_UNDERLYING_MISMATCH', 'PPRouter.UNDERLYING does not match BSC USDT.');
  }
  if (!sameAddress(params.aToken, CONTRACTS.aBnbUSDT)) {
    return fail('ROUTER_ATOKEN_MISMATCH', 'PPRouter.A_TOKEN does not match aBnbUSDT.');
  }
  if (!sameAddress(params.zap, CONTRACTS.zap)) {
    return fail('ROUTER_ZAP_MISMATCH', 'PPRouter.ZAP does not match pinned Zap.');
  }
  return ok();
}

export function assertAaveReserveMatches(reserveAToken: string): GuardResult {
  if (!sameAddress(reserveAToken, CONTRACTS.aBnbUSDT)) {
    return fail(
      'AAVE_ATOKEN_MISMATCH',
      'Aave Pool reserve aTokenAddress[8] does not match aBnbUSDT; hiding supply rate.'
    );
  }
  return ok();
}

export function assertRelayerCapabilities(params: {
  swapsSupported: boolean;
  approvedZap: boolean;
  processors: readonly string[];
  poolPaused: boolean;
  ppUsdtPaused: boolean;
  ppUsdtEnabled: boolean;
  usdtDirectEnabled: boolean;
}): {
  readonly verdictLocked: boolean;
  readonly allowSwapQuote: boolean;
  readonly allowSwapVerdict: boolean;
  readonly relayedYieldVerified: boolean;
  readonly availableNow: boolean;
  readonly exposeDirectUsdtPath: boolean;
  readonly warnings: readonly string[];
} {
  const warnings: string[] = [];
  if (!params.ppUsdtEnabled) warnings.push('ppUSDT asset is disabled in Entrypoint.');
  if (params.poolPaused || params.ppUsdtPaused) warnings.push('PoolVault or ppUSDT is paused.');
  if (!params.swapsSupported) warnings.push('Relayer reports swapsSupported=false.');
  if (!params.approvedZap) warnings.push('RelaySwaps.approvedZaps(zap) is false.');

  const routerInProcessors = params.processors.some((p) => sameAddress(p, CONTRACTS.ppRouter));
  if (!routerInProcessors) {
    warnings.push('PPRouter is absent from relayer processors; relayed yield path unverified.');
  }

  return {
    verdictLocked: !params.ppUsdtEnabled,
    allowSwapQuote: params.swapsSupported,
    allowSwapVerdict: params.swapsSupported && params.approvedZap && params.ppUsdtEnabled,
    relayedYieldVerified: routerInProcessors,
    availableNow: !params.poolPaused && !params.ppUsdtPaused && params.ppUsdtEnabled,
    exposeDirectUsdtPath: params.usdtDirectEnabled,
    warnings,
  };
}

export function resolveSwapFeeFromQuoteOnly(params: {
  assetFeeBps?: number;
  swapQuoteFeeAmount?: string;
}): { readonly ok: boolean; readonly feeShares: bigint | null; readonly error: string | null } {
  // T21: never substitute missing feeBPS with 0 or 10bp; use getSwapQuote feeAmount only.
  if (!params.swapQuoteFeeAmount || !/^\d+$/.test(params.swapQuoteFeeAmount)) {
    return {
      ok: false,
      feeShares: null,
      error: 'Missing valid feeAmount from getSwapQuote; omitted feeBPS is never defaulted.',
    };
  }
  return { ok: true, feeShares: BigInt(params.swapQuoteFeeAmount), error: null };
}

export function validateSwapQuoteRequest(params: {
  commit: boolean;
  recipient: string;
  dustRecipient: string;
}): GuardResult {
  if (params.commit) {
    return fail('COMMIT_FORBIDDEN', 'Committed swap quotes (commit=true) are blocked.');
  }
  if (
    !sameAddress(params.recipient, CONTRACTS.exampleRecipient) ||
    !sameAddress(params.dustRecipient, CONTRACTS.exampleRecipient)
  ) {
    return fail(
      'NON_STANDARD_RECIPIENT',
      'Only the fixed public example recipient is allowed for read-only swap quotes.'
    );
  }
  return ok();
}

export function assertBlockHashParity(beforeHash: string, afterHash: string): GuardResult {
  if (!beforeHash || !afterHash || beforeHash.toLowerCase() !== afterHash.toLowerCase()) {
    return fail(
      'BLOCK_HASH_CHANGED',
      'Block hash changed during read batch; discarding inconsistent reads.'
    );
  }
  return ok();
}

export function assertJsonRpcSuccess<T>(payload: {
  result?: T;
  error?: { code?: number; message?: string };
}): { readonly ok: true; readonly result: T } | { readonly ok: false; readonly error: string } {
  if (payload.error) {
    return {
      ok: false,
      error: `JSON-RPC error ${payload.error.code ?? 'unknown'}: ${payload.error.message ?? 'request failed'}`,
    };
  }
  if (typeof payload.result === 'undefined') {
    return { ok: false, error: 'JSON-RPC response missing result field.' };
  }
  return { ok: true, result: payload.result };
}

export function isQuoteFresh(observedAtMs: number, nowMs: number = Date.now()): boolean {
  const age = nowMs - observedAtMs;
  return age >= 0 && age <= FRESHNESS_WINDOW_MS;
}

export function evaluateAspRootSync(params: {
  aspRoot: string;
  registryRoot: string;
}): {
  readonly synced: boolean;
  readonly holdLiveVerdict: boolean;
  readonly membershipClaim: 'No membership claim';
} {
  const synced = BigInt(params.aspRoot) === BigInt(params.registryRoot);
  return {
    synced,
    holdLiveVerdict: !synced,
    membershipClaim: 'No membership claim',
  };
}

export function sanitizeRateHistory(params: {
  readonly rawSnapshots: readonly {
    id: string | number;
    exchangeRate: string;
    shareDecimals: number;
    assetDecimals: number;
    feeBps: number;
    observationBlock: string | number;
    observationTimestamp: string;
  }[];
  readonly lastSyncedId?: number;
}): {
  readonly observations: readonly RateObservation[];
  readonly isFirstPageOnly: boolean;
  readonly canLabelLastAsLatest: boolean;
  readonly droppedCount: number;
} {
  const seenIds = new Set<number>();
  const clean: RateObservation[] = [];
  let prevId = -1;
  let prevBlock = -1n;
  let prevTime = -1;
  let droppedCount = 0;

  for (const row of params.rawSnapshots) {
    const id = Number(row.id);
    const block = /^\d+$/.test(String(row.observationBlock))
      ? BigInt(row.observationBlock)
      : -1n;
    const rate = /^\d+$/.test(row.exchangeRate) ? BigInt(row.exchangeRate) : -1n;
    const tsMs = Date.parse(row.observationTimestamp);

    if (
      !Number.isInteger(id) ||
      id <= 0 ||
      seenIds.has(id) ||
      block <= 0n ||
      rate <= 0n ||
      !Number.isFinite(tsMs) ||
      row.shareDecimals !== 18 ||
      row.assetDecimals !== 18
    ) {
      droppedCount += 1;
      continue;
    }
    if (id <= prevId || block < prevBlock || tsMs < prevTime) {
      droppedCount += 1;
      continue;
    }

    seenIds.add(id);
    prevId = id;
    prevBlock = block;
    prevTime = tsMs;
    const d = new Date(tsMs);
    const shortDate = d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });

    clean.push({
      id,
      blockNumber: block,
      timestamp: row.observationTimestamp,
      shortDate,
      exchangeRate: rate,
      shareDecimals: row.shareDecimals,
      assetDecimals: row.assetDecimals,
      feeBps: row.feeBps,
    });
  }

  const lastId = clean.length > 0 ? clean[clean.length - 1]!.id : 0;
  const isFirstPageOnly =
    params.rawSnapshots.length >= RATE_HISTORY_PAGE_LIMIT ||
    (params.lastSyncedId !== undefined && lastId < params.lastSyncedId);

  return {
    observations: clean,
    isFirstPageOnly,
    canLabelLastAsLatest: false, // T35: first page is never labeled as latest exchange rate
    droppedCount,
  };
}

const ALLOWED_RPC_METHODS = new Set([
  'eth_chainId',
  'eth_blockNumber',
  'eth_getBlockByNumber',
  'eth_getCode',
  'eth_call',
  'eth_getLogs',
]);

const FORBIDDEN_CALLDATA_SELECTORS = new Set([
  '0x095ea7b3', // approve(address,uint256)
  '0xa9059cbb', // transfer(address,uint256)
  '0x23b872dd', // transferFrom(address,address,uint256)
]);

export function assertReadOnlyRpcCall(method: string, calldata?: string): GuardResult {
  if (!ALLOWED_RPC_METHODS.has(method)) {
    return fail('WRITE_RPC_BLOCKED', `RPC method "${method}" is blocked in read-only mode.`);
  }
  if (calldata && calldata.length >= 10) {
    const selector = calldata.slice(0, 10).toLowerCase();
    if (FORBIDDEN_CALLDATA_SELECTORS.has(selector)) {
      return fail(
        'FORBIDDEN_SELECTOR',
        `Calldata selector ${selector} (approval/transfer) is blocked.`
      );
    }
  }
  return ok();
}

export function assertNoBnbOutputInvented(quoteResponse: {
  feeAmount?: string;
  estimatedOutput?: string;
}): { readonly showBnbOutput: false; readonly label: string } {
  // T44: Relayer swap quote returns fee estimate only; never present an invented BNB output.
  void quoteResponse;
  return {
    showBnbOutput: false,
    label: 'Pre-swap USDT estimate only · Before BNB conversion',
  };
}

export function verifyUnsignedYieldPreview(params: {
  readonly expectedRouter: string;
  readonly expectedShares: bigint;
  readonly expectedMaxUnderlyingIn: bigint;
  readonly expectedPublicSignals: readonly bigint[];
  readonly txTo: string;
  readonly decodedFunctionName: string;
  readonly decodedSharesFromSignals: bigint;
  readonly decodedMaxUnderlyingIn: bigint;
  readonly decodedPublicSignals: readonly bigint[];
}): GuardResult {
  if (!sameAddress(params.txTo, params.expectedRouter)) {
    return fail('UNSIGNED_TO_MISMATCH', 'Unsigned yield deposit target does not match PPRouter.');
  }
  if (params.decodedFunctionName !== 'depositExactShares') {
    return fail('UNSIGNED_FN_MISMATCH', `Unexpected function ${params.decodedFunctionName}.`);
  }
  if (params.decodedSharesFromSignals !== params.expectedShares) {
    return fail('UNSIGNED_SHARES_MISMATCH', 'Decoded share value does not match requested shares.');
  }
  if (params.decodedMaxUnderlyingIn !== params.expectedMaxUnderlyingIn) {
    return fail('UNSIGNED_CAP_MISMATCH', 'Decoded maxUnderlyingIn does not match expected cap.');
  }
  if (params.decodedPublicSignals.length !== params.expectedPublicSignals.length) {
    return fail('UNSIGNED_SIGNALS_LEN', 'Decoded public signals length mismatch.');
  }
  for (let i = 0; i < params.expectedPublicSignals.length; i++) {
    if (params.decodedPublicSignals[i] !== params.expectedPublicSignals[i]) {
      return fail('UNSIGNED_SIGNAL_MISMATCH', `Decoded publicSignal[${i}] mismatch.`);
    }
  }
  return ok();
}

export type SnapshotPresentationStatus = 'replay' | 'live' | 'expired' | 'held';

export interface SnapshotPresentation {
  readonly status: SnapshotPresentationStatus;
  readonly comparisonMode: ComparisonMode;
  readonly isFreshLive: boolean;
  readonly isStaleLive: boolean;
  readonly allowSwapVerdict: boolean;
  readonly verdictLocked: boolean;
  readonly verdictHeldReason: string | null;
  readonly canSaveReviewerCopy: boolean;
  readonly headerSuffix: string;
  readonly receiptModeTag: string;
  readonly drawerHint: string;
  readonly dataModeLabel: string;
}

export function deriveSnapshotPresentation(params: {
  readonly snapshot: PublicDataSnapshot;
  readonly nowMs?: number;
}): SnapshotPresentation {
  const { snapshot } = params;
  const nowMs = params.nowMs ?? Date.now();
  const capabilities = assertRelayerCapabilities({
    swapsSupported: snapshot.swapsSupported,
    approvedZap: snapshot.zapApproved,
    processors: snapshot.routerInProcessors ? [CONTRACTS.ppRouter] : [],
    poolPaused: snapshot.poolPaused,
    ppUsdtPaused: snapshot.ppUsdtPaused,
    ppUsdtEnabled: snapshot.ppUsdtEnabled,
    usdtDirectEnabled: snapshot.usdtDirectEnabled,
  });

  let verdictHeldReason: string | null = null;
  if (!snapshot.aspRootsMatch) {
    verdictHeldReason =
      'ASP root and on-chain ASPRegistry root disagree; live verdict and reviewer export are held.';
  } else if (!capabilities.allowSwapVerdict) {
    verdictHeldReason =
      'Route capability check failed (ppUSDT disabled, swaps unsupported, or zap unapproved); verdict and reviewer export are held.';
  }

  const verdictLocked = verdictHeldReason !== null;
  const blockStr = snapshot.blockNumber.toString();

  if (snapshot.source === 'replay') {
    if (verdictLocked) {
      return {
        status: 'held',
        comparisonMode: 'scenario',
        isFreshLive: false,
        isStaleLive: false,
        allowSwapVerdict: capabilities.allowSwapVerdict,
        verdictLocked: true,
        verdictHeldReason,
        canSaveReviewerCopy: false,
        headerSuffix: `Verdict held · block ${blockStr}`,
        receiptModeTag: 'Held',
        drawerHint: 'Verdict held',
        dataModeLabel: `Replay observation (verdict held · block ${blockStr})`,
      };
    }
    return {
      status: 'replay',
      comparisonMode: 'replay',
      isFreshLive: false,
      isStaleLive: false,
      allowSwapVerdict: capabilities.allowSwapVerdict,
      verdictLocked: false,
      verdictHeldReason: null,
      canSaveReviewerCopy: true,
      headerSuffix: 'Dec 18 replay',
      receiptModeTag: 'Replay',
      drawerHint: 'Replay snapshot',
      dataModeLabel: 'Dec 18 Replay',
    };
  }

  const fresh = isQuoteFresh(snapshot.observedAtMs, nowMs);
  if (verdictLocked) {
    return {
      status: 'held',
      comparisonMode: 'scenario',
      isFreshLive: false,
      isStaleLive: !fresh,
      allowSwapVerdict: capabilities.allowSwapVerdict,
      verdictLocked: true,
      verdictHeldReason,
      canSaveReviewerCopy: false,
      headerSuffix: `Verdict held · block ${blockStr}`,
      receiptModeTag: 'Held',
      drawerHint: 'Verdict held',
      dataModeLabel: `Live observation (verdict held · block ${blockStr})`,
    };
  }

  if (!fresh) {
    return {
      status: 'expired',
      comparisonMode: 'scenario',
      isFreshLive: false,
      isStaleLive: true,
      allowSwapVerdict: capabilities.allowSwapVerdict,
      verdictLocked: false,
      verdictHeldReason: null,
      canSaveReviewerCopy: true,
      headerSuffix: `Expired observation · block ${blockStr}`,
      receiptModeTag: 'Expired',
      drawerHint: 'Expired (>60s)',
      dataModeLabel: `Expired observation (>60s) · block ${blockStr}`,
    };
  }

  return {
    status: 'live',
    comparisonMode: 'live',
    isFreshLive: true,
    isStaleLive: false,
    allowSwapVerdict: capabilities.allowSwapVerdict,
    verdictLocked: false,
    verdictHeldReason: null,
    canSaveReviewerCopy: true,
    headerSuffix: `Live block ${blockStr}`,
    receiptModeTag: 'Live',
    drawerHint: `Block ${blockStr}`,
    dataModeLabel: 'Live (within 60s freshness)',
  };
}

export function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export async function fetchWithSingleRetry(
  fetcher: () => Promise<Response>,
  signal?: AbortSignal,
  backoffMs = 400
): Promise<Response> {
  let attempt = 0;
  while (true) {
    signal?.throwIfAborted();
    attempt += 1;
    try {
      const response = await fetcher();
      signal?.throwIfAborted();
      if ((response.status === 429 || response.status >= 500) && attempt === 1) {
        await delayAbortable(backoffMs, signal);
        signal?.throwIfAborted();
        continue;
      }
      return response;
    } catch (error) {
      if (signal?.aborted) {
        throw signal.reason ?? error;
      }
      if (attempt === 1) {
        await delayAbortable(backoffMs, signal);
        signal?.throwIfAborted();
        continue;
      }
      throw error;
    }
  }
}

function delayAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
