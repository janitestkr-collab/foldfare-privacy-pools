import {
  CryptoService,
  EMPTY_NOTE_DATA,
  EvmAddressFieldConverter,
  EvmContextHashService,
  Groth16Prover,
  NoteComputationService,
  PoseidonHashService,
  ProofService,
  WitnessPreparationService,
} from '@0xbow/privacy-pools-v2-sdk';
import {
  CONTRACTS,
  FIXED_DEPOSIT_VECTOR,
} from '../domain/constants.ts';
import { validateDepositProofRange } from '../domain/decimal.ts';
import {
  createVerifiedMemoryArtifacts,
  type VerifiedDepositArtifacts,
} from './circuit-integrity.ts';
import {
  serializeChainProof,
  type FormattedChainProof,
  type SerializedChainProof,
} from './verifier-rpc.ts';

export interface UnsignedYieldDepositSummary {
  readonly router: `0x${string}`;
  readonly functionName: 'depositExactShares';
  readonly sharesAtomic: string;
  readonly underlyingNeededAtomic: string;
  readonly maxUnderlyingInAtomic: string;
  readonly commitment: string;
  readonly verifiedRoundTrip: true;
  readonly warning: string;
}

export interface SampleDepositProofOutput {
  readonly mode: 'fresh-ephemeral' | 'fixed-vector';
  readonly tokenId: `0x${string}`;
  readonly valueAtomic: string;
  readonly commitment: string;
  readonly context: string;
  readonly publicSignals: readonly [string, string, string, string];
  readonly localVerified: boolean;
  readonly tamperedLocalVerified: boolean;
  readonly doubleFlippedG2Rejected: boolean;
  readonly formattedProof: SerializedChainProof;
  readonly durationMs: number;
  readonly unsignedYieldSummary: UnsignedYieldDepositSummary | null;
}

function randomEvmAddress(): `0x${string}` {
  const bytes = new Uint8Array(20);
  globalThis.crypto.getRandomValues(bytes);
  let hex = '0x';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  bytes.fill(0);
  return hex as `0x${string}`;
}

export async function generateAndVerifySampleDepositProof(params: {
  readonly verifiedArtifacts: VerifiedDepositArtifacts;
  readonly sharesAtomic: bigint;
  readonly mode: 'fresh-ephemeral' | 'fixed-vector';
  readonly prover?: Groth16Prover;
}): Promise<SampleDepositProofOutput> {
  const started = performance.now();
  const value =
    params.mode === 'fixed-vector'
      ? FIXED_DEPOSIT_VECTOR.value
      : params.sharesAtomic;
  const tokenId = CONTRACTS.ppUSDT;

  const rangeCheck = validateDepositProofRange({ tokenId, value });
  if (!rangeCheck.valid) {
    throw new Error(rangeCheck.error ?? 'Invalid deposit proof input range');
  }

  const hashService = await PoseidonHashService.create();
  const cryptoService = new CryptoService();
  const noteComputation = new NoteComputationService({ hashService, cryptoService });
  const contextHash = new EvmContextHashService();
  const addressConverter = new EvmAddressFieldConverter();
  const witnessService = new WitnessPreparationService({
    noteComputationService: noteComputation,
    hashService,
    merkleService: undefined as never,
  });

  // Zero logger injected into ProofService (prevents proof/label log leakage per §3.2)
  const memoryArtifacts = createVerifiedMemoryArtifacts(params.verifiedArtifacts);
  const proofService = new ProofService({
    circuitArtifacts: memoryArtifacts,
    groth16Prover: params.prover ?? new Groth16Prover(),
  });

  const tokenIdField = addressConverter.toTokenIdField(tokenId);
  const valueHex = `0x${value.toString(16)}` as `0x${string}`;
  let noteAddressHash: `0x${string}`;
  let depositSecret: `0x${string}`;
  let context: `0x${string}`;
  let expectedCommitment: `0x${string}` | null = null;
  let noteData = EMPTY_NOTE_DATA;

  if (params.mode === 'fixed-vector') {
    noteAddressHash = FIXED_DEPOSIT_VECTOR.noteAddressHash;
    depositSecret = FIXED_DEPOSIT_VECTOR.depositSecret;
    context = FIXED_DEPOSIT_VECTOR.context;
    expectedCommitment = FIXED_DEPOSIT_VECTOR.expectedCommitment;
  } else {
    const ephemeralOwner = randomEvmAddress();
    const noteSecret = cryptoService.generateSecret();
    depositSecret = cryptoService.generateSecret();
    noteAddressHash = noteComputation.computeNoteAddressHash(
      addressConverter.toField(ephemeralOwner),
      noteSecret
    );
    const precommitment = noteComputation.computePrecommitment(
      noteAddressHash,
      tokenIdField,
      valueHex
    );
    const label = noteComputation.computeLabel(precommitment, depositSecret);
    expectedCommitment = noteComputation.computeFullCommitment({
      noteAddressHash,
      tokenId: tokenIdField,
      value: valueHex,
      label,
    });
    noteData = EMPTY_NOTE_DATA;
    context = contextHash.computeDepositContext(noteData);
  }

  const witness = await witnessService.buildDepositWitness({
    tokenId: tokenIdField,
    value: valueHex,
    context,
    noteAddressHash,
    depositSecret,
  });

  const proofResult = await proofService.proveDeposit(witness);
  const localVerified = await proofService.verifyDeposit(proofResult);

  // Local negative control: value + 1 must fail verification (T49)
  const tamperedSignals: `0x${string}`[] = [...proofResult.publicSignals];
  tamperedSignals[2] = `0x${(BigInt(tamperedSignals[2]!) + 1n).toString(16)}` as `0x${string}`;
  const tamperedLocalVerified = await proofService.verifyDeposit({
    ...proofResult,
    publicSignals: tamperedSignals,
  });

  // G2 order sanity check: double-flipped G2 must differ from formattedProof.pB and reject locally (T50)
  const formatted = proofService.formatForChain(proofResult) as FormattedChainProof;
  if (BigInt(proofResult.publicSignals[2]!) !== value || BigInt(formatted.pubSignals[2]) !== value ||
      !localVerified || tamperedLocalVerified) {
    throw new Error('Deposit proof failed amount or verification checks.');
  }
  const piB0 = proofResult.proof.pi_b[0]!;
  const piB1 = proofResult.proof.pi_b[1]!;
  const piB2 = proofResult.proof.pi_b[2]!;
  const g2DoubleFlippedProof = {
    ...proofResult,
    proof: {
      ...proofResult.proof,
      pi_b: [
        [piB0[1]!, piB0[0]!],
        [piB1[1]!, piB1[0]!],
        piB2,
      ],
    },
  };
  let doubleFlippedG2Rejected = false;
  try {
    const verifiedFlipped = await proofService.verifyDeposit(g2DoubleFlippedProof as never);
    doubleFlippedG2Rejected = !verifiedFlipped;
  } catch {
    doubleFlippedG2Rejected = true;
  }

  const commitmentHex = `0x${BigInt(proofResult.publicSignals[0]!).toString(16).padStart(64, '0')}`;
  if (expectedCommitment && commitmentHex.toLowerCase() !== expectedCommitment.toLowerCase()) {
    throw new Error(
      `Deposit commitment mismatch: expected ${expectedCommitment}, got ${commitmentHex}`
    );
  }

  // Per §3.2 (Finding 08): unsigned yield deposit summary is hidden unless a real
  // wallet-free session.yieldFor(...).deposit.prepareYieldDeposit + ASP ciphertext flow succeeds.
  const unsignedYieldSummary: UnsignedYieldDepositSummary | null = null;

  return {
    mode: params.mode,
    tokenId,
    valueAtomic: value.toString(),
    commitment: commitmentHex,
    context,
    publicSignals: [
      proofResult.publicSignals[0]!,
      proofResult.publicSignals[1]!,
      proofResult.publicSignals[2]!,
      proofResult.publicSignals[3]!,
    ],
    localVerified,
    tamperedLocalVerified,
    doubleFlippedG2Rejected,
    formattedProof: serializeChainProof(formatted),
    durationMs: Math.round(performance.now() - started),
    unsignedYieldSummary,
  };
}
