import { CIRCUIT_ARTIFACTS } from '../domain/constants.ts';

export class CircuitIntegrityError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'CircuitIntegrityError';
    this.code = code;
  }
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  const arr = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < arr.length; i++) {
    out += arr[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export async function verifyCircuitBytes(params: {
  readonly label: 'wasm' | 'zkey' | 'vkey';
  readonly bytes: unknown;
  readonly expectedSha256: string;
}): Promise<Uint8Array> {
  if (!(params.bytes instanceof Uint8Array)) {
    throw new CircuitIntegrityError(
      'INVALID_ARTIFACT_TYPE',
      `Circuit ${params.label} must be provided as raw Uint8Array bytes.`
    );
  }
  if (params.bytes.byteLength === 0) {
    throw new CircuitIntegrityError(
      'EMPTY_ARTIFACT',
      `Circuit ${params.label} artifact is empty.`
    );
  }
  const actual = await sha256Hex(params.bytes);
  if (actual.toLowerCase() !== params.expectedSha256.toLowerCase()) {
    throw new CircuitIntegrityError(
      'HASH_MISMATCH',
      `Circuit ${params.label} SHA-256 mismatch: expected ${params.expectedSha256}, got ${actual}.`
    );
  }
  return params.bytes;
}

export interface VerifiedDepositArtifacts {
  readonly wasm: Uint8Array;
  readonly zkey: Uint8Array;
  readonly vkey: Uint8Array;
  readonly hashes: {
    readonly wasm: string;
    readonly zkey: string;
    readonly vkey: string;
  };
}

export async function verifyAllDepositArtifacts(raw: {
  readonly wasm: unknown;
  readonly zkey: unknown;
  readonly vkey: unknown;
}): Promise<VerifiedDepositArtifacts> {
  const [wasm, zkey, vkey] = await Promise.all([
    verifyCircuitBytes({
      label: 'wasm',
      bytes: raw.wasm,
      expectedSha256: CIRCUIT_ARTIFACTS.wasmSha256,
    }),
    verifyCircuitBytes({
      label: 'zkey',
      bytes: raw.zkey,
      expectedSha256: CIRCUIT_ARTIFACTS.zkeySha256,
    }),
    verifyCircuitBytes({
      label: 'vkey',
      bytes: raw.vkey,
      expectedSha256: CIRCUIT_ARTIFACTS.vkeySha256,
    }),
  ]);
  return {
    wasm,
    zkey,
    vkey,
    hashes: {
      wasm: CIRCUIT_ARTIFACTS.wasmSha256,
      zkey: CIRCUIT_ARTIFACTS.zkeySha256,
      vkey: CIRCUIT_ARTIFACTS.vkeySha256,
    },
  };
}

export function createVerifiedMemoryArtifacts(verified: VerifiedDepositArtifacts) {
  return {
    async isAvailable(circuitName: string): Promise<boolean> {
      return circuitName === 'deposit';
    },
    async getWasm(circuitName: string): Promise<Uint8Array> {
      if (circuitName !== 'deposit') {
        throw new CircuitIntegrityError('UNSUPPORTED_CIRCUIT', `Unsupported circuit: ${circuitName}`);
      }
      return verified.wasm;
    },
    async getProvingKey(circuitName: string): Promise<Uint8Array> {
      if (circuitName !== 'deposit') {
        throw new CircuitIntegrityError('UNSUPPORTED_CIRCUIT', `Unsupported circuit: ${circuitName}`);
      }
      return verified.zkey;
    },
    async getVerificationKey(circuitName: string): Promise<Uint8Array> {
      if (circuitName !== 'deposit') {
        throw new CircuitIntegrityError('UNSUPPORTED_CIRCUIT', `Unsupported circuit: ${circuitName}`);
      }
      if (!(verified.vkey instanceof Uint8Array)) {
        throw new CircuitIntegrityError(
          'INVALID_VKEY_FORMAT',
          'Verification key must be raw UTF-8 JSON bytes (Uint8Array), not a parsed object.'
        );
      }
      return verified.vkey;
    },
  };
}

export async function fetchVerifiedDepositArtifacts(
  baseUrl: string,
  signal?: AbortSignal
): Promise<VerifiedDepositArtifacts> {
  const fetchBytes = async (rel: string): Promise<Uint8Array> => {
    const url = new URL(rel, baseUrl).toString();
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      redirect: 'error',
      signal,
    });
    if (!res.ok) {
      throw new CircuitIntegrityError(
        'FETCH_FAILED',
        `Failed to fetch circuit artifact ${rel}: HTTP ${res.status}.`
      );
    }
    return new Uint8Array(await res.arrayBuffer());
  };

  const [wasm, zkey, vkey] = await Promise.all([
    fetchBytes('circuits/deposit/deposit.wasm'),
    fetchBytes('circuits/deposit/groth16_pkey.zkey'),
    fetchBytes('circuits/deposit/groth16_vkey.json'),
  ]);

  return verifyAllDepositArtifacts({ wasm, zkey, vkey });
}
