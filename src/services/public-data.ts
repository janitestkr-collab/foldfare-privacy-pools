import {
  AddressSchema,
  EvmSwapChainAdapter,
  PPRouterInteractor,
  RelayerInteractor,
  relayerInfoFromDetails,
  yieldDeploymentsFromDetails,
} from '@0xbow/privacy-pools-v2-sdk';
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Abi } from 'viem';
import { computeNetShares } from '../domain/comparison.ts';
import {
  BNB_CHAIN_ID,
  CONTRACTS,
  ENDPOINTS,
  POOL_ID,
  RPC_TIMEOUT_MS,
  UNIT,
  type PublicDataSnapshot,
  type QuantityQuoteSnapshot,
  type StandardShareAmount,
} from '../domain/constants.ts';
import { validateAssetDecimals } from '../domain/decimal.ts';
import {
  assertAaveReserveMatches,
  assertBlockHashParity,
  assertChain56,
  assertNonEmptyBytecode,
  assertPoolIdentity,
  assertRelayerCapabilities,
  assertRouterWiring,
  evaluateAspRootSync,
  fetchWithSingleRetry,
  raceWithAbort,
  resolveSwapFeeFromQuoteOnly,
  sameAddress,
  sanitizeRateHistory,
  validateSwapQuoteRequest,
} from '../domain/guards.ts';
import { callReadOnlyRpc } from './verifier-rpc.ts';

const POOL_VAULT_READ_ABI = parseAbi([
  'function paused() view returns (bool)',
  'function depositVerifier() view returns (address)',
  'function aspRegistry() view returns (address)',
  'function keystore() view returns (address)',
]);

const ENTRYPOINT_READ_ABI = parseAbi([
  'function poolVault() view returns (address)',
  'function assets(address) view returns (bool enabled, uint256 minAmount, uint256 vettingFeeBPS, uint256 maxRelayFee)',
]);

const ASP_REGISTRY_READ_ABI = parseAbi([
  'function latestASPRoot() view returns (uint256)',
]);

const PP_ROUTER_WIRING_ABI = parseAbi([
  'function VAULT() view returns (address)',
  'function UNDERLYING() view returns (address)',
  'function A_TOKEN() view returns (address)',
  'function ZAP() view returns (address)',
]);

const PP_USDT_READ_ABI = parseAbi([
  'function paused() view returns (bool)',
  'function decimals() view returns (uint8)',
  'function exchangeRate() view returns (uint256)',
]);

const AAVE_POOL_READ_ABI = parseAbi([
  'function getReserveData(address asset) view returns (uint256 configuration, uint128 liquidityIndex, uint128 currentLiquidityRate, uint128 variableBorrowIndex, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, uint16 id, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 isolationModeTotalDebt)',
]);

function createHardenedHttpClient(signal?: AbortSignal, fetchImpl?: typeof fetch) {
  const doFetch = fetchImpl ?? fetch;

  const request = async (method: 'GET' | 'POST', url: string, body?: unknown) => {
    signal?.throwIfAborted();
    if (/\/relay(\/|$)/i.test(url)) {
      throw new Error('Relayer submission endpoints (/relay) are blocked.');
    }
    if (body && typeof body === 'object' && 'commit' in body && (body as { commit?: unknown }).commit === true) {
      throw new Error('Committed relayer quotes (commit=true) are blocked.');
    }

    const attemptState: {
      cleanup: (() => void) | null;
      signal: AbortSignal | undefined;
    } = { cleanup: null, signal: undefined };

    try {
      const response = await fetchWithSingleRetry(async () => {
        signal?.throwIfAborted();
        attemptState.cleanup?.();
        attemptState.cleanup = null;

        const controller = new AbortController();
        const timer = setTimeout(
          () => controller.abort(new DOMException('HTTP request timed out', 'TimeoutError')),
          RPC_TIMEOUT_MS
        );
        const onOuterAbort = () =>
          controller.abort(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        if (signal?.aborted) {
          clearTimeout(timer);
          signal.throwIfAborted();
        }
        signal?.addEventListener('abort', onOuterAbort, { once: true });
        attemptState.signal = controller.signal;
        attemptState.cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onOuterAbort);
        };

        return await doFetch(url, {
          method,
          headers: method === 'POST' ? { 'content-type': 'application/json' } : undefined,
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
          body: method === 'POST' ? JSON.stringify(body) : undefined,
        });
      }, signal);

      signal?.throwIfAborted();
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} from ${url}`);
      }
      const parsed = await raceWithAbort(response.json(), attemptState.signal ?? signal);
      signal?.throwIfAborted();
      return parsed;
    } finally {
      attemptState.cleanup?.();
    }
  };

  return {
    get: <T = unknown>(url: string) => request('GET', url) as Promise<T>,
    post: <T = unknown>(url: string, body: unknown) => request('POST', url, body) as Promise<T>,
  };
}

function createPinnedBlockRpcInteractor(params: {
  readonly rpcUrl: string;
  readonly blockTag: `0x${string}`;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
}) {
  return {
    async readContract(req: {
      address: `0x${string}`;
      abi: Abi;
      functionName: string;
      args?: readonly unknown[];
    }): Promise<unknown> {
      const data = encodeFunctionData({
        abi: req.abi,
        functionName: req.functionName as never,
        args: (req.args ?? []) as never,
      });
      const raw = await callReadOnlyRpc<`0x${string}`>({
        rpcUrl: params.rpcUrl,
        method: 'eth_call',
        rpcParams: [{ to: req.address, data }, params.blockTag],
        signal: params.signal,
        fetchImpl: params.fetchImpl,
      });
      return decodeFunctionResult({
        abi: req.abi,
        functionName: req.functionName as never,
        data: raw,
      });
    },
    async getBlockNumber(): Promise<bigint> {
      return BigInt(params.blockTag);
    },
    async getLogs(): Promise<never[]> {
      return [];
    },
  };
}

export interface LiveRefreshResult {
  readonly snapshot: PublicDataSnapshot;
  readonly warnings: readonly string[];
}

export async function fetchLivePublicSnapshot(params?: {
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
}): Promise<LiveRefreshResult> {
  const signal = params?.signal;
  const fetchImpl = params?.fetchImpl;
  const httpClient = createHardenedHttpClient(signal, fetchImpl);

  // 1. Verify chainId === 56 first
  signal?.throwIfAborted();
  const chainHex = await callReadOnlyRpc<`0x${string}`>({
    rpcUrl: ENDPOINTS.rpc,
    method: 'eth_chainId',
    rpcParams: [],
    signal,
    fetchImpl,
  });
  signal?.throwIfAborted();
  const chainId = Number(BigInt(chainHex));
  const chainGuard = assertChain56(chainId);
  if (!chainGuard.ok) {
    throw new Error(chainGuard.message);
  }

  // 2. Pin block before reads
  signal?.throwIfAborted();
  const blockBefore = await callReadOnlyRpc<{
    number: `0x${string}`;
    hash: `0x${string}`;
    timestamp: `0x${string}`;
  }>({
    rpcUrl: ENDPOINTS.rpc,
    method: 'eth_getBlockByNumber',
    rpcParams: ['latest', false],
    signal,
    fetchImpl,
  });
  signal?.throwIfAborted();
  if (!blockBefore?.number || !blockBefore?.hash) {
    throw new Error('Failed to fetch latest BSC block header.');
  }
  const blockTag = blockBefore.number;
  const blockNumber = BigInt(blockBefore.number);
  const blockTimestamp = new Date(Number(BigInt(blockBefore.timestamp)) * 1000).toISOString();

  // 3. Verify non-empty bytecode on critical contracts at pinned block
  signal?.throwIfAborted();
  const bytecodeChecks = await Promise.all(
    [
      ['PoolVault', CONTRACTS.poolVault],
      ['Entrypoint', CONTRACTS.entrypoint],
      ['PPRouter', CONTRACTS.ppRouter],
      ['ppUSDT', CONTRACTS.ppUSDT],
      ['RelaySwaps', CONTRACTS.relaySwaps],
      ['ASPRegistry', CONTRACTS.aspRegistry],
    ].map(async ([label, address]) => {
      const code = await callReadOnlyRpc<string>({
        rpcUrl: ENDPOINTS.rpc,
        method: 'eth_getCode',
        rpcParams: [address, blockTag],
        signal,
        fetchImpl,
      });
      return assertNonEmptyBytecode(label!, code);
    })
  );
  const badBytecode = bytecodeChecks.find((c) => !c.ok);
  if (badBytecode) {
    throw new Error(badBytecode.message);
  }

  // 4. Create fresh uncached SDK interactors bound to pinned block
  const rpcInteractor = createPinnedBlockRpcInteractor({
    rpcUrl: ENDPOINTS.rpc,
    blockTag,
    signal,
    fetchImpl,
  });
  const routerInteractor = new PPRouterInteractor({
    rpcInteractor: rpcInteractor as never,
    contractAddress: CONTRACTS.ppRouter,
  });
  const swapAdapter = new EvmSwapChainAdapter({
    rpcInteractor: rpcInteractor as never,
  });

  // 5. Fetch on-chain wiring, dynamic depositVerifier(), ASP endpoints, and relayer details in parallel
  const [
    poolPaused,
    depositVerifier,
    vaultAspRegistry,
    vaultKeystore,
    entrypointPoolVault,
    ppUsdtAssetCfg,
    usdtAssetCfg,
    registryRootRaw,
    routerVault,
    routerUnderlying,
    routerAToken,
    routerZap,
    ppUsdtPaused,
    ppUsdtDecimals,
    exchangeRate,
    zapApproved,
    aaveReserve,
    aspPubKeyRes,
    entrypointsRes,
    aspRootRes,
    rateHistoryRes,
  ] = await Promise.all([
    rpcInteractor.readContract({
      address: CONTRACTS.poolVault,
      abi: POOL_VAULT_READ_ABI,
      functionName: 'paused',
    }) as Promise<boolean>,
    rpcInteractor.readContract({
      address: CONTRACTS.poolVault,
      abi: POOL_VAULT_READ_ABI,
      functionName: 'depositVerifier',
    }) as Promise<`0x${string}`>,
    rpcInteractor.readContract({
      address: CONTRACTS.poolVault,
      abi: POOL_VAULT_READ_ABI,
      functionName: 'aspRegistry',
    }) as Promise<`0x${string}`>,
    rpcInteractor.readContract({
      address: CONTRACTS.poolVault,
      abi: POOL_VAULT_READ_ABI,
      functionName: 'keystore',
    }) as Promise<`0x${string}`>,
    rpcInteractor.readContract({
      address: CONTRACTS.entrypoint,
      abi: ENTRYPOINT_READ_ABI,
      functionName: 'poolVault',
    }) as Promise<`0x${string}`>,
    rpcInteractor.readContract({
      address: CONTRACTS.entrypoint,
      abi: ENTRYPOINT_READ_ABI,
      functionName: 'assets',
      args: [CONTRACTS.ppUSDT],
    }) as Promise<readonly [boolean, bigint, bigint, bigint]>,
    rpcInteractor.readContract({
      address: CONTRACTS.entrypoint,
      abi: ENTRYPOINT_READ_ABI,
      functionName: 'assets',
      args: [CONTRACTS.usdt],
    }) as Promise<readonly [boolean, bigint, bigint, bigint]>,
    rpcInteractor.readContract({
      address: CONTRACTS.aspRegistry,
      abi: ASP_REGISTRY_READ_ABI,
      functionName: 'latestASPRoot',
    }) as Promise<bigint>,
    rpcInteractor.readContract({
      address: CONTRACTS.ppRouter,
      abi: PP_ROUTER_WIRING_ABI,
      functionName: 'VAULT',
    }) as Promise<`0x${string}`>,
    rpcInteractor.readContract({
      address: CONTRACTS.ppRouter,
      abi: PP_ROUTER_WIRING_ABI,
      functionName: 'UNDERLYING',
    }) as Promise<`0x${string}`>,
    rpcInteractor.readContract({
      address: CONTRACTS.ppRouter,
      abi: PP_ROUTER_WIRING_ABI,
      functionName: 'A_TOKEN',
    }) as Promise<`0x${string}`>,
    rpcInteractor.readContract({
      address: CONTRACTS.ppRouter,
      abi: PP_ROUTER_WIRING_ABI,
      functionName: 'ZAP',
    }) as Promise<`0x${string}`>,
    rpcInteractor.readContract({
      address: CONTRACTS.ppUSDT,
      abi: PP_USDT_READ_ABI,
      functionName: 'paused',
    }) as Promise<boolean>,
    rpcInteractor.readContract({
      address: CONTRACTS.ppUSDT,
      abi: PP_USDT_READ_ABI,
      functionName: 'decimals',
    }) as Promise<number>,
    rpcInteractor.readContract({
      address: CONTRACTS.ppUSDT,
      abi: PP_USDT_READ_ABI,
      functionName: 'exchangeRate',
    }) as Promise<bigint>,
    swapAdapter.isApprovedZap(CONTRACTS.zap, CONTRACTS.relaySwaps),
    rpcInteractor.readContract({
      address: CONTRACTS.aavePool,
      abi: AAVE_POOL_READ_ABI,
      functionName: 'getReserveData',
      args: [CONTRACTS.usdt],
    }) as Promise<readonly unknown[]>,
    httpClient.get<{ publicKey: string }>(`${ENDPOINTS.asp}/public-key`),
    httpClient.get<{
      pools: readonly {
        poolId: string;
        chainId: string;
        entrypoint: string;
        poolVault: string;
        keystore: string;
      }[];
    }>(`${ENDPOINTS.asp}/global/public/entrypoints`),
    httpClient.get<{ root: string }>(
      `${ENDPOINTS.asp}/association-set/root?chainId=${BNB_CHAIN_ID}&entrypoint=${CONTRACTS.entrypoint.toLowerCase()}`
    ),
    httpClient.get<{
      ppUsdcAddress: string;
      lastSyncedId?: number;
      snapshots: readonly {
        id: string;
        exchangeRate: string;
        shareDecimals: number;
        assetDecimals: number;
        feeBps: number;
        observationBlock: string;
        observationTimestamp: string;
      }[];
    }>(
      `${ENDPOINTS.asp}/${BNB_CHAIN_ID}/public/ppusdc-rate-history?asset=${CONTRACTS.ppUSDT.toLowerCase()}`
    ),
  ]);
  signal?.throwIfAborted();

  // 6. Validate wiring & decimals
  if (
    !sameAddress(vaultAspRegistry, CONTRACTS.aspRegistry) ||
    !sameAddress(vaultKeystore, CONTRACTS.keystore) ||
    !sameAddress(entrypointPoolVault, CONTRACTS.poolVault)
  ) {
    throw new Error('Core PoolVault / Entrypoint / Keystore / ASPRegistry wiring mismatch.');
  }

  const routerGuard = assertRouterWiring({
    vault: routerVault,
    underlying: routerUnderlying,
    aToken: routerAToken,
    zap: routerZap,
  });
  if (!routerGuard.ok) {
    throw new Error(routerGuard.message);
  }

  const decCheck = validateAssetDecimals({
    symbol: 'ppUSDT',
    observedDecimals: Number(ppUsdtDecimals),
    expectedDecimals: 18,
  });
  if (!decCheck.valid) {
    throw new Error(decCheck.error ?? 'ppUSDT decimals mismatch');
  }

  // Validate dynamic depositVerifier bytecode
  signal?.throwIfAborted();
  const verifierCode = await callReadOnlyRpc<string>({
    rpcUrl: ENDPOINTS.rpc,
    method: 'eth_getCode',
    rpcParams: [depositVerifier, blockTag],
    signal,
    fetchImpl,
  });
  signal?.throwIfAborted();
  const verifierCodeGuard = assertNonEmptyBytecode('depositVerifier', verifierCode);
  if (!verifierCodeGuard.ok) {
    throw new Error(verifierCodeGuard.message);
  }

  // Validate ASP pool identity
  const bscPool = entrypointsRes.pools.find(
    (p) => Number(p.chainId) === BNB_CHAIN_ID && sameAddress(p.entrypoint, CONTRACTS.entrypoint)
  );
  if (!bscPool) {
    throw new Error('BNB Chain pool missing from Global ASP entrypoints.');
  }
  const poolGuard = assertPoolIdentity({
    chainId: Number(bscPool.chainId),
    poolId: Number(bscPool.poolId),
    entrypoint: bscPool.entrypoint,
  });
  if (!poolGuard.ok) {
    throw new Error(poolGuard.message);
  }

  // Validate ASP root sync with 1 optional re-check if initially mismatched (T37)
  let aspRoot = aspRootRes.root;
  let rootEval = evaluateAspRootSync({
    aspRoot,
    registryRoot: registryRootRaw.toString(),
  });
  if (!rootEval.synced) {
    signal?.throwIfAborted();
    const retryRoot = await httpClient.get<{ root: string }>(
      `${ENDPOINTS.asp}/association-set/root?chainId=${BNB_CHAIN_ID}&entrypoint=${CONTRACTS.entrypoint.toLowerCase()}`
    );
    signal?.throwIfAborted();
    aspRoot = retryRoot.root;
    rootEval = evaluateAspRootSync({
      aspRoot,
      registryRoot: registryRootRaw.toString(),
    });
  }

  // Validate Aave reserve[8] aToken match (T33)
  const reserveAToken = String(aaveReserve[8] ?? '');
  const aaveGuard = assertAaveReserveMatches(reserveAToken);
  const aaveSupplyRateRay = aaveGuard.ok ? BigInt(aaveReserve[2] as bigint) : null;

  // 7. Relayer details + BOTH 10 & 100 standard quotes via fresh RelayerInteractor (hiding user choice!)
  signal?.throwIfAborted();
  const relayerEndpoint = {
    url: ENDPOINTS.relayer,
    name: '0xbow BNB Relayer',
    status: 'active' as const,
    chainId: BNB_CHAIN_ID,
    chainType: 'evm' as const,
  };
  const rawDetails = await httpClient.get<Record<string, unknown>>(
    `${ENDPOINTS.relayer}/v1/details/evm/${BNB_CHAIN_ID}`
  );
  signal?.throwIfAborted();
  const bootstrapInfo = relayerInfoFromDetails(relayerEndpoint as never, rawDetails as never);
  const relayerInteractor = new RelayerInteractor({
    relayers: [bootstrapInfo],
    httpClient: httpClient as never,
    addressSchema: AddressSchema,
  });
  const chainDetails = await relayerInteractor.getChainDetails(relayerEndpoint as never);
  signal?.throwIfAborted();
  const relayerInfo = relayerInfoFromDetails(relayerEndpoint as never, chainDetails);
  const yieldDeploys = yieldDeploymentsFromDetails(chainDetails);
  const ppUsdtYield = yieldDeploys.find((y) => sameAddress(y.ppUSDC, CONTRACTS.ppUSDT));
  if (!ppUsdtYield || ppUsdtYield.underlyingSymbol !== 'USDT' || ppUsdtYield.underlyingDecimals !== 18) {
    throw new Error('Relayer yield deployment does not match ppUSDT/USDT (18 decimals).');
  }

  const maxRelayFeeShares = ppUsdtAssetCfg[3];
  const capabilities = assertRelayerCapabilities({
    swapsSupported: Boolean(chainDetails.swapsSupported),
    approvedZap: zapApproved,
    processors: (chainDetails.processors ?? []) as readonly string[],
    poolPaused,
    ppUsdtPaused,
    ppUsdtEnabled: Boolean(ppUsdtAssetCfg[0]),
    usdtDirectEnabled: Boolean(usdtAssetCfg[0]),
  });

  if (!capabilities.allowSwapQuote) {
    throw new Error('Relayer reports swapsSupported=false; swap quote aborted.');
  }

  const fetchQuantitySnapshot = async (
    shareLabel: StandardShareAmount
  ): Promise<QuantityQuoteSnapshot> => {
    signal?.throwIfAborted();
    const shares = BigInt(shareLabel) * UNIT;
    const swapReq = {
      asset: CONTRACTS.ppUSDT,
      outputToken: CONTRACTS.bnbNative,
      amount: shares.toString(),
      recipient: CONTRACTS.exampleRecipient,
      dustRecipient: CONTRACTS.exampleRecipient,
      minOutputAmount: '0',
      extraGas: false,
      commit: false,
    };
    const reqGuard = validateSwapQuoteRequest({
      commit: swapReq.commit,
      recipient: swapReq.recipient,
      dustRecipient: swapReq.dustRecipient,
    });
    if (!reqGuard.ok) {
      throw new Error(reqGuard.message);
    }

    const [swapQuote, routerQuote, grossWithdrawUsdt] = await Promise.all([
      relayerInteractor.getSwapQuote(relayerInfo as never, swapReq as never),
      routerInteractor.quote(shares),
      routerInteractor.quoteWithdraw(shares),
    ]);
    signal?.throwIfAborted();

    const feeCheck = resolveSwapFeeFromQuoteOnly({
      swapQuoteFeeAmount: String(swapQuote.feeAmount ?? ''),
    });
    if (!feeCheck.ok || feeCheck.feeShares === null) {
      throw new Error(feeCheck.error ?? 'Missing swap quote feeAmount');
    }

    const relayFeeShares = feeCheck.feeShares;
    // Enforce on-chain maxRelayFee (0n = unlimited) and N = Q - F - H > 0 BEFORE quoteWithdraw (Finding 06 / T17)
    const netCheck = computeNetShares(shares, relayFeeShares, maxRelayFeeShares);
    if (!netCheck.ok) {
      throw new Error(netCheck.message);
    }
    const afterRelayShares = shares - relayFeeShares;
    if (afterRelayShares <= 0n) {
      throw new Error(`Relay fee exceeds ${shareLabel} ppUSDT.`);
    }

    const [afterRelayUsdt, afterBufferUsdt] = await Promise.all([
      routerInteractor.quoteWithdraw(afterRelayShares),
      routerInteractor.quoteWithdraw(netCheck.netShares),
    ]);
    signal?.throwIfAborted();

    return {
      shares,
      shareLabel,
      quoteUnderlyingNeeded: routerQuote.underlyingNeeded,
      grossWithdrawUsdt,
      relayFeeShares,
      afterRelayUsdt,
      bufferShares: netCheck.bufferShares,
      netShares: netCheck.netShares,
      afterBufferUsdt,
      txCost: String(swapQuote.txCost ?? ''),
      gasPrice: String(swapQuote.gasPrice ?? ''),
    };
  };

  // Always fetch BOTH 10 and 100 together so user selection is not leaked to relayer/RPC
  signal?.throwIfAborted();
  const [quote10, quote100] = await Promise.all([
    fetchQuantitySnapshot(10),
    fetchQuantitySnapshot(100),
  ]);

  // 8. Re-check block hash parity AFTER all reads (T39)
  signal?.throwIfAborted();
  const blockAfter = await callReadOnlyRpc<{ hash: `0x${string}` }>({
    rpcUrl: ENDPOINTS.rpc,
    method: 'eth_getBlockByNumber',
    rpcParams: [blockTag, false],
    signal,
    fetchImpl,
  });
  signal?.throwIfAborted();
  const parity = assertBlockHashParity(blockBefore.hash, blockAfter?.hash ?? '');
  if (!parity.ok) {
    throw new Error(parity.message);
  }

  // 9. Sanitize historical rate observations (verify ppUsdcAddress matches ppUSDT!)
  if (!sameAddress(rateHistoryRes.ppUsdcAddress, CONTRACTS.ppUSDT)) {
    throw new Error('ASP rate-history ppUsdcAddress does not match ppUSDT.');
  }
  const sanitizedHistory = sanitizeRateHistory({
    rawSnapshots: rateHistoryRes.snapshots ?? [],
    lastSyncedId: rateHistoryRes.lastSyncedId,
  });
  if (sanitizedHistory.observations.length === 0) {
    throw new Error(
      'ASP rate-history returned no usable historical reference observations; keeping pinned replay.'
    );
  }

  const warnings: string[] = [...capabilities.warnings];
  if (!aaveGuard.ok) warnings.push(aaveGuard.message);
  if (rootEval.holdLiveVerdict) {
    warnings.push('ASP root and on-chain ASPRegistry root disagree; holding live verdict.');
  }

  // Pick evenly spaced clean observations plus id=2 (Sep 4) for compact selector
  const allObs = sanitizedHistory.observations;
  const curatedObs =
    allObs.length <= 8
      ? allObs
      : [
          allObs[0]!,
          allObs[Math.floor(allObs.length * 0.25)]!,
          allObs[Math.floor(allObs.length * 0.5)]!,
          allObs[Math.floor(allObs.length * 0.75)]!,
          allObs[allObs.length - 1]!,
        ];

  return {
    snapshot: {
      source: 'live',
      chainId: BNB_CHAIN_ID,
      poolId: POOL_ID,
      blockNumber,
      blockTimestamp,
      blockHash: blockBefore.hash,
      observedAtMs: Date.now(),
      depositVerifier,
      aspPublicKey: aspPubKeyRes.publicKey,
      aspRoot,
      registryRoot: registryRootRaw.toString(),
      aspRootsMatch: rootEval.synced,
      zapApproved,
      swapsSupported: Boolean(chainDetails.swapsSupported),
      routerInProcessors: capabilities.relayedYieldVerified,
      poolPaused,
      ppUsdtPaused,
      ppUsdtEnabled: Boolean(ppUsdtAssetCfg[0]),
      usdtDirectEnabled: Boolean(usdtAssetCfg[0]),
      maxRelayFeeShares,
      currentExchangeRate: exchangeRate,
      aaveSupplyRateRay,
      rateHistoryPageOnly: sanitizedHistory.isFirstPageOnly,
      lastSyncedRateId: rateHistoryRes.lastSyncedId ?? 0,
      observations: curatedObs,
      rateHistory: allObs,
      quotes: {
        10: quote10,
        100: quote100,
      },
    },
    warnings,
  };
}
