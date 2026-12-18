import '../polyfills.ts';
import { buildBn128 } from 'ffjavascript';
import { Groth16Prover } from '@0xbow/privacy-pools-v2-sdk';
import type { StandardShareAmount } from '../domain/constants.ts';
import { fetchVerifiedDepositArtifacts } from '../services/circuit-integrity.ts';
import {
  generateAndVerifySampleDepositProof,
  type SampleDepositProofOutput,
} from '../services/deposit-proof.ts';

export interface ProverWorkerRequest {
  readonly type: 'prove';
  readonly gen: number;
  readonly baseUrl: string;
  readonly shareAmount: StandardShareAmount;
  readonly mode: 'fresh-ephemeral' | 'fixed-vector';
  readonly quoteUnderlyingNeededAtomic?: string;
}

export type ProverWorkerResponse =
  | {
      readonly type: 'progress';
      readonly gen: number;
      readonly stage: string;
    }
  | {
      readonly type: 'result';
      readonly gen: number;
      readonly output: SampleDepositProofOutput;
    }
  | {
      readonly type: 'error';
      readonly gen: number;
      readonly message: string;
    };

let singleThreadCurveReady = false;

async function ensureSingleThreadBn128(): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  if (singleThreadCurveReady && g.curve_bn128) return;
  // Pre-seed globalThis.curve_bn128 with singleThread=true so snarkjs/ffjavascript
  // runs both fullProve and verify inside this same-origin Worker with ZERO blob:/data: sub-workers.
  const curve = await buildBn128(true);
  g.curve_bn128 = curve;
  singleThreadCurveReady = true;
}

self.addEventListener('message', async (event: MessageEvent<ProverWorkerRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'prove') return;

  try {
    self.postMessage({
      type: 'progress',
      gen: msg.gen,
      stage: 'Verifying SHA-256 of deposit.wasm, zkey, and vkey…',
    } satisfies ProverWorkerResponse);

    const verifiedArtifacts = await fetchVerifiedDepositArtifacts(msg.baseUrl);

    self.postMessage({
      type: 'progress',
      gen: msg.gen,
      stage: 'Initializing single-thread BN254 prover…',
    } satisfies ProverWorkerResponse);

    await ensureSingleThreadBn128();

    self.postMessage({
      type: 'progress',
      gen: msg.gen,
      stage: 'Generating Groth16 deposit proof and verifying locally…',
    } satisfies ProverWorkerResponse);

    const output = await generateAndVerifySampleDepositProof({
      verifiedArtifacts,
      shareAmount: msg.shareAmount,
      mode: msg.mode,
      quoteUnderlyingNeeded: msg.quoteUnderlyingNeededAtomic
        ? BigInt(msg.quoteUnderlyingNeededAtomic)
        : undefined,
      prover: new Groth16Prover(),
    });

    // Scrub artifact copies before posting
    verifiedArtifacts.wasm.fill(0);
    verifiedArtifacts.zkey.fill(0);
    verifiedArtifacts.vkey.fill(0);

    self.postMessage({
      type: 'result',
      gen: msg.gen,
      output,
    } satisfies ProverWorkerResponse);
  } catch (err) {
    self.postMessage({
      type: 'error',
      gen: msg.gen,
      message: err instanceof Error ? err.message : String(err),
    } satisfies ProverWorkerResponse);
  }
});
