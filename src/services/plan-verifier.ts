import { bytesToHex, hexToBytes, keccak256 } from 'viem';
import { FIXED_DEPOSIT_VECTOR } from '../domain/constants.ts';
import {
  callReadOnlyRpc, checkDepositProofOnChain, deserializeChainProof,
  encodeVerifyProofCalldata, type SerializedChainProof,
} from './verifier-rpc.ts';

export async function checkPlan(params: {
  rpcUrl: string;
  verifierAddress: `0x${string}`;
  control: SerializedChainProof;
  local: SerializedChainProof;
  shares: bigint;
  signal: AbortSignal;
}) {
  const { rpcUrl, signal, verifierAddress } = params;
  const control = deserializeChainProof(params.control);
  const local = deserializeChainProof(params.local);
  if (control.pubSignals[0] !== BigInt(FIXED_DEPOSIT_VECTOR.expectedCommitment) ||
      control.pubSignals[2] !== FIXED_DEPOSIT_VECTOR.value ||
      local.pubSignals[2] !== params.shares) throw new Error('Proof binding mismatch.');
  const chain = await callReadOnlyRpc<string>({ rpcUrl, signal, method: 'eth_chainId', rpcParams: [] });
  if (BigInt(chain) !== 56n) throw new Error('Expected BNB Chain.');
  const live = await checkDepositProofOnChain({ rpcUrl, signal, verifierAddress, proof: control });
  const runtime = await callReadOnlyRpc<`0x${string}`>({
    rpcUrl, signal, method: 'eth_getCode', rpcParams: [live.verifierAddress, live.blockTag],
  });
  if (!/^0x([a-f\d]{2}){1,24576}$/i.test(runtime)) throw new Error('Missing verifier bytecode.');

  // Deposit value is a public signal. Run the stateless verifier locally with
  // fresh EVM state and no remote state provider for each private check.
  const { createEVM } = await import('@ethereumjs/evm');
  async function run(extra: bigint) {
    signal.throwIfAborted();
    const evm = await createEVM();
    const [commitment, token, value, context] = local.pubSignals;
    const data = encodeVerifyProofCalldata({ ...local,
      pubSignals: [commitment, token, value + extra, context] });
    const result = await evm.runCode({ code: hexToBytes(runtime), data: hexToBytes(data),
      gasLimit: 1_000_000n, isStatic: true });
    const word = bytesToHex(result.returnValue);
    if (result.exceptionError || !/^0x0{63}[01]$/.test(word)) {
      throw new Error('Local replay of verifier bytecode unavailable.');
    }
    return BigInt(word) === 1n;
  }
  return { ...live, runtimeHash: keccak256(runtime),
    localAccepted: await run(0n), localTamperedAccepted: await run(1n) };
}

export type PlanCheck = Awaited<ReturnType<typeof checkPlan>>;
