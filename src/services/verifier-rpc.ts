import { decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem';
import { RPC_TIMEOUT_MS } from '../domain/constants.ts';
import {
  assertJsonRpcSuccess,
  assertReadOnlyRpcCall,
  fetchWithSingleRetry,
} from '../domain/guards.ts';

export const DEPOSIT_VERIFIER_ABI = parseAbi([
  'function verifyProof(uint256[2] _pA, uint256[2][2] _pB, uint256[2] _pC, uint256[4] _pubSignals) view returns (bool)',
]);

export interface FormattedChainProof {
  readonly pA: readonly [bigint, bigint];
  readonly pB: readonly [readonly [bigint, bigint], readonly [bigint, bigint]];
  readonly pC: readonly [bigint, bigint];
  readonly pubSignals: readonly [bigint, bigint, bigint, bigint];
}

export interface SerializedChainProof {
  readonly pA: readonly [string, string];
  readonly pB: readonly [readonly [string, string], readonly [string, string]];
  readonly pC: readonly [string, string];
  readonly pubSignals: readonly [string, string, string, string];
}

export function serializeChainProof(proof: FormattedChainProof): SerializedChainProof {
  return {
    pA: [proof.pA[0].toString(), proof.pA[1].toString()],
    pB: [
      [proof.pB[0][0].toString(), proof.pB[0][1].toString()],
      [proof.pB[1][0].toString(), proof.pB[1][1].toString()],
    ],
    pC: [proof.pC[0].toString(), proof.pC[1].toString()],
    pubSignals: [
      proof.pubSignals[0].toString(),
      proof.pubSignals[1].toString(),
      proof.pubSignals[2].toString(),
      proof.pubSignals[3].toString(),
    ],
  };
}

export function deserializeChainProof(proof: SerializedChainProof): FormattedChainProof {
  return {
    pA: [BigInt(proof.pA[0]), BigInt(proof.pA[1])],
    pB: [
      [BigInt(proof.pB[0][0]), BigInt(proof.pB[0][1])],
      [BigInt(proof.pB[1][0]), BigInt(proof.pB[1][1])],
    ],
    pC: [BigInt(proof.pC[0]), BigInt(proof.pC[1])],
    pubSignals: [
      BigInt(proof.pubSignals[0]),
      BigInt(proof.pubSignals[1]),
      BigInt(proof.pubSignals[2]),
      BigInt(proof.pubSignals[3]),
    ],
  };
}

export function doubleFlipG2(proof: FormattedChainProof): FormattedChainProof {
  return {
    pA: proof.pA,
    pB: [
      [proof.pB[0][1], proof.pB[0][0]],
      [proof.pB[1][1], proof.pB[1][0]],
    ],
    pC: proof.pC,
    pubSignals: proof.pubSignals,
  };
}

export function encodeVerifyProofCalldata(proof: FormattedChainProof): `0x${string}` {
  return encodeFunctionData({
    abi: DEPOSIT_VERIFIER_ABI,
    functionName: 'verifyProof',
    args: [
      [proof.pA[0], proof.pA[1]],
      [
        [proof.pB[0][0], proof.pB[0][1]],
        [proof.pB[1][0], proof.pB[1][1]],
      ],
      [proof.pC[0], proof.pC[1]],
      [
        proof.pubSignals[0],
        proof.pubSignals[1],
        proof.pubSignals[2],
        proof.pubSignals[3],
      ],
    ],
  });
}

let rpcSeq = 1;

export async function callReadOnlyRpc<T = unknown>(params: {
  readonly rpcUrl: string;
  readonly method: string;
  readonly rpcParams: readonly unknown[];
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}): Promise<T> {
  const firstParam = params.rpcParams[0];
  const calldata =
    firstParam && typeof firstParam === 'object' && 'data' in firstParam
      ? String((firstParam as { data?: unknown }).data ?? '')
      : undefined;

  const guard = assertReadOnlyRpcCall(params.method, calldata);
  if (!guard.ok) {
    throw new Error(guard.message);
  }

  const doFetch = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? RPC_TIMEOUT_MS;

  const response = await fetchWithSingleRetry(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onOuterAbort = () => controller.abort();
    params.signal?.addEventListener('abort', onOuterAbort, { once: true });

    try {
      return await doFetch(params.rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: rpcSeq++,
          method: params.method,
          params: params.rpcParams,
        }),
      });
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onOuterAbort);
    }
  }, params.signal);

  if (!response.ok) {
    throw new Error(`RPC HTTP ${response.status} on ${params.method}`);
  }

  const json = (await response.json()) as {
    result?: T;
    error?: { code?: number; message?: string };
  };
  const checked = assertJsonRpcSuccess(json);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  return checked.result;
}

export interface OnChainVerifierCheckResult {
  readonly verifierAddress: `0x${string}`;
  readonly blockTag: string;
  readonly validProofAccepted: boolean;
  readonly tamperedValueAccepted: boolean;
  readonly originalValueAtomic: string;
  readonly tamperedValueAtomic: string;
}

export async function checkDepositProofOnChain(params: {
  readonly rpcUrl: string;
  readonly verifierAddress: `0x${string}`;
  readonly proof: FormattedChainProof;
  readonly blockTag?: string;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
}): Promise<OnChainVerifierCheckResult> {
  const tag = params.blockTag ?? 'latest';
  const validCalldata = encodeVerifyProofCalldata(params.proof);
  const tamperedProof: FormattedChainProof = {
    ...params.proof,
    pubSignals: [
      params.proof.pubSignals[0],
      params.proof.pubSignals[1],
      params.proof.pubSignals[2] + 1n,
      params.proof.pubSignals[3],
    ],
  };
  const tamperedCalldata = encodeVerifyProofCalldata(tamperedProof);

  const [validHex, tamperedHex] = await Promise.all([
    callReadOnlyRpc<`0x${string}`>({
      rpcUrl: params.rpcUrl,
      method: 'eth_call',
      rpcParams: [{ to: params.verifierAddress, data: validCalldata }, tag],
      signal: params.signal,
      fetchImpl: params.fetchImpl,
    }),
    callReadOnlyRpc<`0x${string}`>({
      rpcUrl: params.rpcUrl,
      method: 'eth_call',
      rpcParams: [{ to: params.verifierAddress, data: tamperedCalldata }, tag],
      signal: params.signal,
      fetchImpl: params.fetchImpl,
    }),
  ]);

  const validProofAccepted = Boolean(
    decodeFunctionResult({
      abi: DEPOSIT_VERIFIER_ABI,
      functionName: 'verifyProof',
      data: validHex,
    })
  );
  const tamperedValueAccepted = Boolean(
    decodeFunctionResult({
      abi: DEPOSIT_VERIFIER_ABI,
      functionName: 'verifyProof',
      data: tamperedHex,
    })
  );

  return {
    verifierAddress: params.verifierAddress,
    blockTag: tag,
    validProofAccepted,
    tamperedValueAccepted,
    originalValueAtomic: params.proof.pubSignals[2].toString(),
    tamperedValueAtomic: (params.proof.pubSignals[2] + 1n).toString(),
  };
}
