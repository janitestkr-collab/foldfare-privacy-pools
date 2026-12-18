import { formatTrimmedExactUnits } from './decimal.ts';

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

export const DISCLOSABLE_FIELD_ORDER: readonly DisclosableFieldKey[] = [
  'route',
  'block',
  'reference',
  'quantity',
  'fee',
  'buffer',
  'delta',
];

export const NUMERIC_DISCLOSURE_FIELDS: readonly DisclosableFieldKey[] = [
  'quantity',
  'fee',
  'buffer',
  'delta',
];

const EXPECTED_FIELD_META: Record<
  DisclosableFieldKey,
  { readonly index: number; readonly type: 'string' | 'bigint'; readonly unit: string }
> = {
  route: { index: 0, type: 'string', unit: 'chain+route' },
  block: { index: 1, type: 'string', unit: 'block+hash' },
  reference: { index: 2, type: 'string', unit: 'observation' },
  quantity: { index: 3, type: 'bigint', unit: 'ppUSDT-atomic' },
  fee: { index: 4, type: 'bigint', unit: 'ppUSDT-atomic' },
  buffer: { index: 5, type: 'bigint', unit: 'ppUSDT-atomic' },
  delta: { index: 6, type: 'bigint', unit: 'USDT-atomic' },
};

const ALLOWED_PAYLOAD_KEYS = new Set([
  'version',
  'root',
  'disclosedFields',
  'omittedFieldCount',
  'boundary',
]);

const ALLOWED_FIELD_KEYS = new Set([
  'index',
  'key',
  'type',
  'unit',
  'value',
  'saltHex',
  'siblings',
]);

const ALLOWED_SIBLING_KEYS = new Set(['position', 'hash']);

export function normalizeSelectedDisclosures(
  selected: readonly DisclosableFieldKey[]
): readonly DisclosableFieldKey[] {
  const set = new Set<DisclosableFieldKey>();
  for (const key of selected) {
    if (key in EXPECTED_FIELD_META) {
      set.add(key);
    }
  }
  return DISCLOSABLE_FIELD_ORDER.filter((key) => set.has(key));
}

export function hasNumericDisclosure(selected: readonly DisclosableFieldKey[]): boolean {
  const normalized = normalizeSelectedDisclosures(selected);
  return normalized.some((k) => NUMERIC_DISCLOSURE_FIELDS.includes(k));
}

export interface ReviewerSlipPreviewLine {
  readonly key: DisclosableFieldKey;
  readonly label: string;
  readonly value: string;
  readonly atomicValue: string | null;
  readonly presaveValue: string;
}

export interface ReviewerSlipPreview {
  readonly selectedFields: readonly DisclosableFieldKey[];
  readonly caption: string;
  readonly lines: readonly ReviewerSlipPreviewLine[];
  readonly excludedNote: string;
  readonly includesNumeric: boolean;
}

export function buildReviewerSlipPreview(params: {
  readonly selected: readonly DisclosableFieldKey[];
  readonly fields: ReviewerAllFields;
  readonly blockNumber: bigint;
}): ReviewerSlipPreview {
  const selectedFields = normalizeSelectedDisclosures(params.selected);
  const includesNumeric = hasNumericDisclosure(selectedFields);

  let caption: string;
  if (selectedFields.length === 0) {
    caption = 'No fields selected';
  } else if (
    selectedFields.length === 2 &&
    selectedFields[0] === 'route' &&
    selectedFields[1] === 'block'
  ) {
    caption = 'Route and block only';
  } else {
    caption = `Disclosing ${selectedFields.length} of 7: ${selectedFields.join(', ')}`;
  }

  const lines: ReviewerSlipPreviewLine[] = selectedFields.map((key) => {
    switch (key) {
      case 'route':
        return {
          key,
          label: 'Route',
          value: 'BNB Chain · ppUSDT to BNB',
          atomicValue: null,
          presaveValue: params.fields.route,
        };
      case 'block':
        return {
          key,
          label: 'Block',
          value: `Block ${params.blockNumber.toString()}`,
          atomicValue: null,
          presaveValue: `Block ${params.fields.block}`,
        };
      case 'reference':
        return {
          key,
          label: 'Reference',
          value: params.fields.reference,
          atomicValue: null,
          presaveValue: params.fields.reference,
        };
      case 'quantity': {
        const display = `${formatTrimmedExactUnits(BigInt(params.fields.quantity), 18)} ppUSDT`;
        const atomic = `${params.fields.quantity} ppUSDT-atomic`;
        return {
          key,
          label: 'Quantity',
          value: display,
          atomicValue: atomic,
          presaveValue: `${display} (${atomic})`,
        };
      }
      case 'fee': {
        const display = `${formatTrimmedExactUnits(BigInt(params.fields.fee), 18)} ppUSDT`;
        const atomic = `${params.fields.fee} ppUSDT-atomic`;
        return {
          key,
          label: 'Relay fee',
          value: display,
          atomicValue: atomic,
          presaveValue: `${display} (${atomic})`,
        };
      }
      case 'buffer': {
        const display = `${formatTrimmedExactUnits(BigInt(params.fields.buffer), 18)} ppUSDT`;
        const atomic = `${params.fields.buffer} ppUSDT-atomic`;
        return {
          key,
          label: '30 bp buffer',
          value: display,
          atomicValue: atomic,
          presaveValue: `${display} (${atomic})`,
        };
      }
      case 'delta': {
        const display = `${formatTrimmedExactUnits(BigInt(params.fields.delta), 18)} USDT`;
        const atomic = `${params.fields.delta} USDT-atomic`;
        return {
          key,
          label: 'Delta',
          value: display,
          atomicValue: atomic,
          presaveValue: `${display} (${atomic})`,
        };
      }
    }
  });

  const excludedNote =
    selectedFields.length === 0
      ? 'Select at least one field to export a reviewer copy.'
      : includesNumeric
        ? 'Numeric fields included: share amount may be revealed or inferred from this copy.'
        : 'Amount excluded from this copy';

  return {
    selectedFields,
    caption,
    lines,
    excludedNote,
    includesNumeric,
  };
}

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
  const normalized = normalizeSelectedDisclosures(selected);
  const set = new Set(normalized);
  if (normalized.length === 0) {
    return ['No fields selected. Select at least one field to create a reviewer copy.'];
  }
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
  if (set.has('reference')) {
    warnings.push(
      'Reference observation ID discloses which historical benchmark date and exchange rate were selected.'
    );
  }
  if (warnings.length === 0) {
    if (normalized.length === 2 && set.has('route') && set.has('block')) {
      warnings.push('Route and block only: share amount, fee, buffer, and delta are excluded.');
    } else {
      warnings.push(
        `Disclosing ${normalized.join(', ')} only: share amount, fee, buffer, and delta are excluded.`
      );
    }
  } else if (!hasNumericDisclosure(normalized)) {
    warnings.push('Share amount, fee, buffer, and delta remain excluded from this copy.');
  }
  return warnings;
}

export async function createReviewerCopy(params: {
  readonly fields: ReviewerAllFields;
  readonly disclose: readonly DisclosableFieldKey[];
  readonly salts?: readonly Uint8Array[];
  readonly signal?: AbortSignal;
}): Promise<{
  readonly payload: ReviewerCopyPayload;
  readonly disposableBuffers: readonly Uint8Array[];
}> {
  params.signal?.throwIfAborted();
  const specs = buildCanonicalLeafSpecs(params.fields);
  const ownedSalts = params.salts === undefined;
  const salts = params.salts ?? generateReviewerSalts();
  if (salts.length !== 8) {
    throw new Error('Expected 8 salts for 8-leaf Merkle tree.');
  }

  try {
    const level0: Uint8Array[] = [];
    for (let i = 0; i < 8; i++) {
      params.signal?.throwIfAborted();
      level0.push(await hashReviewerLeaf(i, specs[i]!, salts[i]!));
      params.signal?.throwIfAborted();
    }

    const level1: Uint8Array[] = [];
    for (let i = 0; i < 8; i += 2) {
      params.signal?.throwIfAborted();
      level1.push(await hashNode(level0[i]!, level0[i + 1]!));
      params.signal?.throwIfAborted();
    }

    const level2: Uint8Array[] = [];
    for (let i = 0; i < 4; i += 2) {
      params.signal?.throwIfAborted();
      level2.push(await hashNode(level1[i]!, level1[i + 1]!));
      params.signal?.throwIfAborted();
    }

    params.signal?.throwIfAborted();
    const rootBytes = await hashNode(level2[0]!, level2[1]!);
    params.signal?.throwIfAborted();
    const root = `0x${bytesToHex(rootBytes)}`;

    const normalizedSelected = normalizeSelectedDisclosures(params.disclose);
    const selectedSet = new Set(normalizedSelected);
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
  } catch (err) {
    if (ownedSalts) {
      for (const s of salts) {
        s.fill(0);
      }
    }
    throw err;
  }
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
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      valid: false,
      root: null,
      expectedRootMatched: null,
      verifiedKeys: [],
      errors: ['Reviewer copy must be a JSON object.'],
    };
  }

  const rawObj = payload as Record<string, unknown>;
  for (const k of Object.keys(rawObj)) {
    if (!ALLOWED_PAYLOAD_KEYS.has(k)) {
      errors.push(`Unexpected top-level key "${k}" in reviewer copy.`);
    }
  }

  const p = payload as Partial<ReviewerCopyPayload>;
  if (p.version !== REVIEWER_COPY_VERSION) {
    errors.push(`Unsupported reviewer copy version: ${String(p.version)}.`);
  }
  if (typeof p.root !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(p.root)) {
    errors.push('Invalid or missing 32-byte Merkle root.');
  }
  if (typeof p.boundary !== 'string' || p.boundary.trim().length === 0) {
    errors.push('Reviewer copy missing boundary string.');
  }
  if (
    !Array.isArray(p.disclosedFields) ||
    p.disclosedFields.length === 0 ||
    p.disclosedFields.length > 7
  ) {
    errors.push('Reviewer copy must disclose between 1 and 7 fields.');
  }
  if (
    typeof p.omittedFieldCount !== 'number' ||
    !Number.isInteger(p.omittedFieldCount) ||
    (Array.isArray(p.disclosedFields) && p.omittedFieldCount !== 7 - p.disclosedFields.length)
  ) {
    errors.push('Reviewer copy omittedFieldCount does not match 7 minus disclosed field count.');
  }

  if (errors.length > 0) {
    return {
      valid: false,
      root: typeof p.root === 'string' ? p.root : null,
      expectedRootMatched: null,
      verifiedKeys: [],
      errors,
    };
  }

  const verifiedKeys: string[] = [];
  const seenIndices = new Set<number>();
  const seenKeys = new Set<string>();
  const declaredRoot = p.root!.toLowerCase();

  for (const field of p.disclosedFields!) {
    if (!field || typeof field !== 'object' || Array.isArray(field)) {
      errors.push('Disclosed field entry must be an object.');
      continue;
    }

    const fieldRec = field as unknown as Record<string, unknown>;
    let extraFieldKey = false;
    for (const fk of Object.keys(fieldRec)) {
      if (!ALLOWED_FIELD_KEYS.has(fk)) {
        errors.push(`Unexpected key "${fk}" in disclosed field entry.`);
        extraFieldKey = true;
      }
    }
    if (extraFieldKey) continue;

    if (
      typeof field.index !== 'number' ||
      !Number.isInteger(field.index) ||
      field.index < 0 ||
      field.index > 6 ||
      typeof field.key !== 'string' ||
      REVIEWER_FIELD_ORDER[field.index] !== field.key
    ) {
      errors.push(`Field "${String(field.key)}" has invalid leaf index ${String(field.index)}.`);
      continue;
    }

    const key = field.key as DisclosableFieldKey;
    if (seenIndices.has(field.index) || seenKeys.has(key)) {
      errors.push(`Duplicate disclosed field "${key}" (index ${field.index}).`);
      continue;
    }
    seenIndices.add(field.index);
    seenKeys.add(key);

    const expectedMeta = EXPECTED_FIELD_META[key];
    if (field.type !== expectedMeta.type) {
      errors.push(
        `Field "${key}" has invalid type "${String(field.type)}" (expected "${expectedMeta.type}").`
      );
      continue;
    }
    if (field.unit !== expectedMeta.unit) {
      errors.push(
        `Field "${key}" has invalid unit "${String(field.unit)}" (expected "${expectedMeta.unit}").`
      );
      continue;
    }
    if (typeof field.value !== 'string' || field.value.length === 0) {
      errors.push(`Field "${key}" must have a non-empty string value.`);
      continue;
    }
    if (expectedMeta.type === 'bigint' && !/^-?\d+$/.test(field.value)) {
      errors.push(`Field "${key}" must be an integer atomic value string.`);
      continue;
    }
    if (typeof field.saltHex !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(field.saltHex)) {
      errors.push(`Field "${key}" must include a 32-byte 0x-prefixed saltHex.`);
      continue;
    }
    if (!Array.isArray(field.siblings) || field.siblings.length !== 3) {
      errors.push(`Field "${key}" must include exactly 3 Merkle siblings.`);
      continue;
    }

    let siblingError = false;
    for (let lvl = 0; lvl < 3; lvl++) {
      const sib = field.siblings[lvl] as unknown;
      if (!sib || typeof sib !== 'object' || Array.isArray(sib)) {
        errors.push(`Field "${key}" sibling[${lvl}] must be an object.`);
        siblingError = true;
        break;
      }
      const sibRec = sib as Record<string, unknown>;
      for (const sk of Object.keys(sibRec)) {
        if (!ALLOWED_SIBLING_KEYS.has(sk)) {
          errors.push(`Field "${key}" sibling[${lvl}] has unexpected key "${sk}".`);
          siblingError = true;
        }
      }
      if (siblingError) break;
      const expectedPosition = ((field.index >> lvl) & 1) === 1 ? 'left' : 'right';
      if (sibRec.position !== 'left' && sibRec.position !== 'right') {
        errors.push(
          `Field "${key}" sibling[${lvl}] has invalid position "${String(sibRec.position)}".`
        );
        siblingError = true;
        break;
      }
      if (sibRec.position !== expectedPosition) {
        errors.push(
          `Field "${key}" sibling[${lvl}] position "${sibRec.position}" does not match index ${field.index} parity (expected "${expectedPosition}").`
        );
        siblingError = true;
        break;
      }
      if (typeof sibRec.hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(sibRec.hash)) {
        errors.push(`Field "${key}" sibling[${lvl}] must include a 32-byte 0x-prefixed hash.`);
        siblingError = true;
        break;
      }
    }
    if (siblingError) continue;

    try {
      const salt = hexToBytes(field.saltHex);
      let current = await hashReviewerLeaf(
        field.index,
        {
          key,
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
        errors.push(`Merkle proof mismatch for field "${key}".`);
      } else {
        verifiedKeys.push(key);
      }
    } catch (err) {
      errors.push(
        `Failed to verify field "${key}": ${err instanceof Error ? err.message : String(err)}`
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
