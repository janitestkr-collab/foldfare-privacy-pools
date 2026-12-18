export const REVIEWER_COPY_VERSION = 'foldfare.reviewer-copy.v1' as const;

export const REVIEWER_FIELD_ORDER = [
  'route',
  'block',
  'reference',
  'quantity',
  'fee',
  'buffer',
  'delta',
  'version',
] as const;

export type ReviewerLeafKey = (typeof REVIEWER_FIELD_ORDER)[number];
export type DisclosableFieldKey = Exclude<ReviewerLeafKey, 'version'>;

export const DEFAULT_DISCLOSED_FIELDS: readonly DisclosableFieldKey[] = ['route', 'block'];

export interface ReviewerFieldSpec {
  readonly key: ReviewerLeafKey;
  readonly type: 'string' | 'bigint' | 'version';
  readonly unit: string;
  readonly value: string;
}

export interface ReviewerAllFields {
  readonly route: string;
  readonly block: string;
  readonly reference: string;
  readonly quantity: string;
  readonly fee: string;
  readonly buffer: string;
  readonly delta: string;
}

export interface DisclosedLeafProof {
  readonly index: number;
  readonly key: DisclosableFieldKey;
  readonly type: 'string' | 'bigint';
  readonly unit: string;
  readonly value: string;
  readonly saltHex: string;
  readonly siblings: readonly {
    readonly position: 'left' | 'right';
    readonly hash: string;
  }[];
}

export interface ReviewerCopyPayload {
  readonly version: typeof REVIEWER_COPY_VERSION;
  readonly root: string;
  readonly disclosedFields: readonly DisclosedLeafProof[];
  readonly omittedFieldCount: number;
  readonly boundary: string;
}

const LEAF_DOMAIN = new TextEncoder().encode('\x00foldfare:leaf:v1:');
const NODE_DOMAIN = new TextEncoder().encode('\x01foldfare:node:v1:');

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function encodeLengthPrefixed(str: string): Uint8Array {
  const body = new TextEncoder().encode(str);
  const out = new Uint8Array(4 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length, false);
  out.set(body, 4);
  return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return new Uint8Array(digest);
}

export function buildCanonicalLeafSpecs(fields: ReviewerAllFields): readonly ReviewerFieldSpec[] {
  return [
    { key: 'route', type: 'string', unit: 'chain+route', value: fields.route },
    { key: 'block', type: 'string', unit: 'block+hash', value: fields.block },
    { key: 'reference', type: 'string', unit: 'observation', value: fields.reference },
    { key: 'quantity', type: 'bigint', unit: 'ppUSDT-atomic', value: fields.quantity },
    { key: 'fee', type: 'bigint', unit: 'ppUSDT-atomic', value: fields.fee },
    { key: 'buffer', type: 'bigint', unit: 'ppUSDT-atomic', value: fields.buffer },
    { key: 'delta', type: 'bigint', unit: 'USDT-atomic', value: fields.delta },
    { key: 'version', type: 'version', unit: 'schema', value: REVIEWER_COPY_VERSION },
  ];
}

export async function hashReviewerLeaf(
  index: number,
  spec: ReviewerFieldSpec,
  salt: Uint8Array
): Promise<Uint8Array> {
  if (salt.length !== 32) {
    throw new Error('Reviewer leaf salt must be exactly 32 bytes.');
  }
  const indexBuf = new Uint8Array(1);
  indexBuf[0] = index;
  const preimage = concatBytes([
    LEAF_DOMAIN,
    indexBuf,
    encodeLengthPrefixed(REVIEWER_COPY_VERSION),
    encodeLengthPrefixed(spec.key),
    encodeLengthPrefixed(spec.type),
    encodeLengthPrefixed(spec.unit),
    encodeLengthPrefixed(spec.value),
    salt,
  ]);
  return sha256Bytes(preimage);
}

async function hashNode(left: Uint8Array, right: Uint8Array): Promise<Uint8Array> {
  return sha256Bytes(concatBytes([NODE_DOMAIN, left, right]));
}

export function generateReviewerSalts(): readonly Uint8Array[] {
  const salts: Uint8Array[] = [];
  for (let i = 0; i < 8; i++) {
    const s = new Uint8Array(32);
    if (i < 7) {
      globalThis.crypto.getRandomValues(s);
    }
    // Leaf 7 is the fixed version leaf (all-zero deterministic salt)
    salts.push(s);
  }
  return salts;
}

export function describeInferenceRisks(
  selected: readonly DisclosableFieldKey[]
): readonly string[] {
  const set = new Set(selected);
  const warnings: string[] = [];
  if (set.has('quantity')) {
    warnings.push('Quantity directly discloses which standard share amount was evaluated.');
  }
  if (set.has('buffer')) {
    warnings.push('Buffer equals floor(quantity * 30 / 10000), allowing direct quantity recovery.');
  }
  if (set.has('delta') && set.has('reference')) {
    warnings.push('Delta combined with reference rate narrows the evaluated share amount.');
  }
  if (set.has('delta') && !set.has('quantity')) {
    warnings.push('Delta sign and magnitude distinguish the 10 vs 100 ppUSDT examples.');
  }
  if (set.has('fee')) {
    warnings.push('Fee timing may narrow which relayer quote window was observed.');
  }
  if (warnings.length === 0) {
    warnings.push('Route and block only: share amount, fee, buffer, and delta are excluded.');
  }
  return warnings;
}

export async function createReviewerCopy(params: {
  readonly fields: ReviewerAllFields;
  readonly disclose: readonly DisclosableFieldKey[];
  readonly salts?: readonly Uint8Array[];
}): Promise<{
  readonly payload: ReviewerCopyPayload;
  readonly disposableBuffers: readonly Uint8Array[];
}> {
  const specs = buildCanonicalLeafSpecs(params.fields);
  const salts = params.salts ?? generateReviewerSalts();
  if (salts.length !== 8) {
    throw new Error('Expected 8 salts for 8-leaf Merkle tree.');
  }

  const level0: Uint8Array[] = [];
  for (let i = 0; i < 8; i++) {
    level0.push(await hashReviewerLeaf(i, specs[i]!, salts[i]!));
  }

  const level1: Uint8Array[] = [];
  for (let i = 0; i < 8; i += 2) {
    level1.push(await hashNode(level0[i]!, level0[i + 1]!));
  }

  const level2: Uint8Array[] = [];
  for (let i = 0; i < 4; i += 2) {
    level2.push(await hashNode(level1[i]!, level1[i + 1]!));
  }

  const rootBytes = await hashNode(level2[0]!, level2[1]!);
  const root = `0x${bytesToHex(rootBytes)}`;

  const selectedSet = new Set(params.disclose);
  const disclosedFields: DisclosedLeafProof[] = [];

  for (let idx = 0; idx < 7; idx++) {
    const spec = specs[idx]!;
    const key = spec.key as DisclosableFieldKey;
    if (!selectedSet.has(key)) continue;

    const sib0Idx = idx ^ 1;
    const sib1Idx = (idx >> 1) ^ 1;
    const sib2Idx = (idx >> 2) ^ 1;

    disclosedFields.push({
      index: idx,
      key,
      type: spec.type as 'string' | 'bigint',
      unit: spec.unit,
      value: spec.value,
      saltHex: `0x${bytesToHex(salts[idx]!)}`,
      siblings: [
        { position: sib0Idx < idx ? 'left' : 'right', hash: `0x${bytesToHex(level0[sib0Idx]!)}` },
        {
          position: sib1Idx < idx >> 1 ? 'left' : 'right',
          hash: `0x${bytesToHex(level1[sib1Idx]!)}`,
        },
        {
          position: sib2Idx < idx >> 2 ? 'left' : 'right',
          hash: `0x${bytesToHex(level2[sib2Idx]!)}`,
        },
      ],
    });
  }

  const payload: ReviewerCopyPayload = {
    version: REVIEWER_COPY_VERSION,
    root,
    disclosedFields,
    omittedFieldCount: 7 - disclosedFields.length,
    boundary:
      'Consistent only with an already-shared root. Not an issuer signature, proof of funds, ASP approval, or Solidity proof.',
  };

  return { payload, disposableBuffers: salts };
}

export interface ReviewerVerificationResult {
  readonly valid: boolean;
  readonly root: string | null;
  readonly expectedRootMatched: boolean | null;
  readonly verifiedKeys: readonly string[];
  readonly errors: readonly string[];
}

export async function verifyReviewerCopy(
  payload: unknown,
  expectedRoot?: string
): Promise<ReviewerVerificationResult> {
  const errors: string[] = [];
  if (!payload || typeof payload !== 'object') {
    return {
      valid: false,
      root: null,
      expectedRootMatched: null,
      verifiedKeys: [],
      errors: ['Reviewer copy must be a JSON object.'],
    };
  }

  const p = payload as Partial<ReviewerCopyPayload>;
  if (p.version !== REVIEWER_COPY_VERSION) {
    errors.push(`Unsupported reviewer copy version: ${String(p.version)}.`);
  }
  if (!p.root || !/^0x[0-9a-fA-F]{64}$/.test(p.root)) {
    errors.push('Invalid or missing 32-byte Merkle root.');
  }
  if (!Array.isArray(p.disclosedFields) || p.disclosedFields.length === 0) {
    errors.push('Reviewer copy has no disclosed fields to verify.');
  }

  if (errors.length > 0) {
    return {
      valid: false,
      root: p.root ?? null,
      expectedRootMatched: null,
      verifiedKeys: [],
      errors,
    };
  }

  const verifiedKeys: string[] = [];
  const declaredRoot = p.root!.toLowerCase();

  for (const field of p.disclosedFields!) {
    if (
      typeof field.index !== 'number' ||
      field.index < 0 ||
      field.index > 6 ||
      REVIEWER_FIELD_ORDER[field.index] !== field.key
    ) {
      errors.push(`Field "${String(field.key)}" has invalid leaf index ${String(field.index)}.`);
      continue;
    }
    if (!Array.isArray(field.siblings) || field.siblings.length !== 3) {
      errors.push(`Field "${field.key}" must include exactly 3 Merkle siblings.`);
      continue;
    }
    try {
      const salt = hexToBytes(field.saltHex);
      let current = await hashReviewerLeaf(
        field.index,
        {
          key: field.key,
          type: field.type,
          unit: field.unit,
          value: field.value,
        },
        salt
      );
      for (const sib of field.siblings) {
        const sibBytes = hexToBytes(sib.hash);
        if (sibBytes.length !== 32) {
          throw new Error('Sibling hash must be 32 bytes.');
        }
        current =
          sib.position === 'left'
            ? await hashNode(sibBytes, current)
            : await hashNode(current, sibBytes);
      }
      const computed = `0x${bytesToHex(current)}`.toLowerCase();
      if (computed !== declaredRoot) {
        errors.push(`Merkle proof mismatch for field "${field.key}".`);
      } else {
        verifiedKeys.push(field.key);
      }
    } catch (err) {
      errors.push(
        `Failed to verify field "${field.key}": ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  let expectedRootMatched: boolean | null = null;
  if (expectedRoot && expectedRoot.trim().length > 0) {
    expectedRootMatched = expectedRoot.trim().toLowerCase() === declaredRoot;
    if (!expectedRootMatched) {
      errors.push('Declared root does not match expected shared root.');
    }
  }

  return {
    valid: errors.length === 0,
    root: declaredRoot,
    expectedRootMatched,
    verifiedKeys,
    errors,
  };
}
