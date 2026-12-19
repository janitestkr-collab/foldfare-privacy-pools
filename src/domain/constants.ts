export const BNB_CHAIN_ID = 56 as const;
export const POOL_ID = 3 as const;
export const UNIT = 10n ** 18n;
export const SWAP_BUFFER_BPS = 30n;
export const BPS_DENOMINATOR = 10_000n;
export const MIN_DEPOSIT_PPUSDT = 10n * UNIT;
export const OBSERVED_MAX_RELAY_FEE_PPUSDT = 1_200n * UNIT;
/** @deprecated Renamed to OBSERVED_MAX_RELAY_FEE_PPUSDT (Entrypoint assets().maxRelayFee). */
export const MAX_DEPOSIT_PPUSDT = OBSERVED_MAX_RELAY_FEE_PPUSDT;
export const MAX_UINT128_EXCLUSIVE = 1n << 128n;
export const MAX_UINT160_EXCLUSIVE = 1n << 160n;
export const FRESHNESS_WINDOW_MS = 60_000;
export const IDLE_WIPE_MS = 5 * 60_000;
export const RPC_TIMEOUT_MS = 8_000;
export const RATE_HISTORY_PAGE_LIMIT = 1_000;

export const ENDPOINTS = {
  asp: 'https://api-v2.0xbow.io',
  relayer: 'https://relayer-v2-prod-149184580131.us-east1.run.app',
  rpc: 'https://bsc-rpc.publicnode.com',
} as const;

export const CONTRACTS = {
  poolVault: '0x0Eb42804BF897662aF851370eaeAdcDBEC1b97ed',
  entrypoint: '0xca1e072236D231130059eeA6Bfceb7F4e9a1F0C3',
  keystore: '0x6E463391c79b7e1A88eF26E0B023f9A6C9938a71',
  aspRegistry: '0x259C0BEa1d783c202509BD3b2688d23b8AEf58B0',
  privacyPoolRelay: '0x01a8Fa4dbb60187aD8d3c3d08E7Fb8C14198A461',
  relaySwaps: '0xd0395c08DD8eA7671a7A65bDca8E473e8E8260a8',
  ppRouter: '0x9929Ad2Edc2E0B5D59C3f5b2910812D0c8b84E16',
  ppUSDT: '0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2',
  aBnbUSDT: '0xa9251ca9DE909CB71783723713B21E4233fbf1B1',
  aavePool: '0x6807dc923806fe8fd134338eabca509979a7e0cb',
  usdt: '0x55d398326f99059fF775485246999027B3197955',
  zap: '0xc0FBB5D5936a6f089C1B30Ff0Fd0BEAd27b9F766',
  bnbNative: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE',
  exampleRecipient: '0x1111111111111111111111111111111111111111',
  observedDepositVerifier: '0x60969d067270ea8538ae83344d941a57e30e11c9',
} as const;

export const CIRCUIT_ARTIFACTS = {
  wasmPath: './circuits/deposit/deposit.wasm',
  zkeyPath: './circuits/deposit/groth16_pkey.zkey',
  vkeyPath: './circuits/deposit/groth16_vkey.json',
  wasmSha256: '833e7b3c44a900a95496009a36284e11f57ba0385fab6b63f92075750817550a',
  zkeySha256: 'e6fb5283c7b7511b0422a773d9f054925969e47e8ddf55a6b38b590c951a73a4',
  vkeySha256: '923f71ca381d6f8ee07c18807f738c4b2617494388efc4b1f914c3253f01da86',
  wasmBytes: 2_337_270,
  zkeyBytes: 1_234_244,
  vkeyBytes: 3_741,
} as const;

export const FIXED_DEPOSIT_VECTOR = {
  tokenId: CONTRACTS.ppUSDT,
  value: 10n * UNIT,
  context: '0x0000000000000000000000000000000000000000000000000000000000000012' as const,
  noteAddressHash: '0x0000000000000000000000000000000000000000000000000000000000000078' as const,
  depositSecret: '0x0000000000000000000000000000000000000000000000000000000000000056' as const,
  expectedCommitment:
    '0x262ea5a8db24f62664041ad02a3a617b63744f967e4c34fc5db2bd6a09d5ab28' as const,
} as const;

export type StandardShareAmount = 10 | 100;

export interface RateObservation {
  readonly id: number;
  readonly blockNumber: bigint;
  readonly timestamp: string;
  readonly shortDate: string;
  readonly exchangeRate: bigint;
  readonly shareDecimals: number;
  readonly assetDecimals: number;
  readonly feeBps: number;
}

export const REPLAY_RATE_OBSERVATIONS: readonly RateObservation[] = [
  {
    id: 2,
    blockNumber: 119_974_051n,
    timestamp: '2026-09-04T19:24:03.000Z',
    shortDate: 'Sep 4',
    exchangeRate: 1_000_011_092_667_063_436n,
    shareDecimals: 18,
    assetDecimals: 18,
    feeBps: 2000,
  },
  {
    id: 1663,
    blockNumber: 123_975_155n,
    timestamp: '2026-09-25T15:45:13.000Z',
    shortDate: 'Sep 25',
    exchangeRate: 1_001_316_984_776_067_179n,
    shareDecimals: 18,
    assetDecimals: 18,
    feeBps: 2000,
  },
  {
    id: 3995,
    blockNumber: 127_965_083n,
    timestamp: '2026-10-16T10:48:21.000Z',
    shortDate: 'Oct 16',
    exchangeRate: 1_002_658_312_961_462_073n,
    shareDecimals: 18,
    assetDecimals: 18,
    feeBps: 2000,
  },
] as const;

export interface QuantityQuoteSnapshot {
  readonly shares: bigint;
  readonly shareLabel: StandardShareAmount;
  readonly quoteUnderlyingNeeded: bigint;
  readonly grossWithdrawUsdt: bigint;
  readonly relayFeeShares: bigint;
  readonly afterRelayUsdt: bigint;
  readonly bufferShares: bigint;
  readonly netShares: bigint;
  readonly afterBufferUsdt: bigint;
  readonly txCost: string;
  readonly gasPrice: string;
}

export interface PublicDataSnapshot {
  readonly source: 'replay' | 'live';
  readonly chainId: number;
  readonly poolId: number;
  readonly blockNumber: bigint;
  readonly blockTimestamp: string;
  readonly blockHash: string;
  readonly observedAtMs: number;
  readonly depositVerifier: `0x${string}`;
  readonly aspPublicKey: string;
  readonly aspRoot: string;
  readonly registryRoot: string;
  readonly aspRootsMatch: boolean;
  readonly zapApproved: boolean;
  readonly swapsSupported: boolean;
  readonly routerInProcessors: boolean;
  readonly poolPaused: boolean;
  readonly ppUsdtPaused: boolean;
  readonly ppUsdtEnabled: boolean;
  readonly usdtDirectEnabled: boolean;
  readonly maxRelayFeeShares: bigint;
  readonly currentExchangeRate: bigint;
  readonly aaveSupplyRateRay: bigint | null;
  readonly rateHistoryPageOnly: boolean;
  readonly lastSyncedRateId: number;
  readonly observations: readonly RateObservation[];
  readonly rateHistory?: readonly RateObservation[];
  readonly quotes: Record<StandardShareAmount, QuantityQuoteSnapshot>;
}

export const REPLAY_SNAPSHOT: PublicDataSnapshot = {
  source: 'replay',
  chainId: BNB_CHAIN_ID,
  poolId: POOL_ID,
  blockNumber: 140_008_501n,
  blockTimestamp: '2026-12-18T05:23:09Z',
  blockHash: '0xa3e5b5fe1ecbabb8f3d7bf91da5fc9199f0c15fbe95e345b985931caa3066b88',
  observedAtMs: Date.parse('2026-12-18T05:23:09Z'),
  depositVerifier: CONTRACTS.observedDepositVerifier,
  aspPublicKey: '0x3f651e2321b9b78c3690064b025b610942cbf755e28d44726378cf853cfd8f34',
  aspRoot: '16491065246755639217767258514354485441518074889057233007607026279806697683393',
  registryRoot: '16491065246755639217767258514354485441518074889057233007607026279806697683393',
  aspRootsMatch: true,
  zapApproved: true,
  swapsSupported: true,
  routerInProcessors: true,
  poolPaused: false,
  ppUsdtPaused: false,
  ppUsdtEnabled: true,
  usdtDirectEnabled: false,
  maxRelayFeeShares: OBSERVED_MAX_RELAY_FEE_PPUSDT,
  currentExchangeRate: 1_006_212_731_102_114_002n,
  aaveSupplyRateRay: 14_764_503_506_427_307_790_526_560n,
  rateHistoryPageOnly: true,
  lastSyncedRateId: 3995,
  observations: REPLAY_RATE_OBSERVATIONS,
  quotes: {
    10: {
      shares: 10n * UNIT,
      shareLabel: 10,
      quoteUnderlyingNeeded: 10_062_127_311_021_140_024n,
      grossWithdrawUsdt: 10_062_127_311_021_140_021n,
      relayFeeShares: 56_901_985_092_668_563n,
      afterRelayUsdt: 10_004_871_809_195_914_208n,
      bufferShares: 30_000_000_000_000_000n,
      netShares: 9_913_098_014_907_331_437n,
      afterBufferUsdt: 9_974_685_427_262_850_788n,
      txCost: '2650000',
      gasPrice: '50000000',
    },
    100: {
      shares: 100n * UNIT,
      shareLabel: 100,
      quoteUnderlyingNeeded: 100_621_273_110_211_400_213n,
      grossWithdrawUsdt: 100_621_273_110_211_400_210n,
      relayFeeShares: 56_901_985_092_668_563n,
      afterRelayUsdt: 100_564_017_608_386_174_398n,
      bufferShares: 300_000_000_000_000_000n,
      netShares: 99_643_098_014_907_331_437n,
      afterBufferUsdt: 100_262_153_789_055_540_198n,
      txCost: '2650000',
      gasPrice: '50000000',
    },
  },
};
