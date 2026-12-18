import {
  SCHEME_CANONICAL,
  deriveStealthAddress,
  generateEphemeralKeyPair,
} from '@0xbow/privacy-pools-v2-sdk/stealth';
import type { CanonicalMetaAddress } from '@0xbow/privacy-pools-v2-sdk/stealth';

export interface StealthPreviewState {
  readonly schemeId: typeof SCHEME_CANONICAL;
  readonly metaAddress: CanonicalMetaAddress;
  readonly ephemeralPubKey: string;
  readonly stealthAddress: string;
  readonly viewTagHex: string;
  readonly boundaryNote: string;
  readonly disposableBuffers: readonly Uint8Array[];
}

export function createEphemeralCanonicalMetaAddress(): {
  readonly metaAddress: CanonicalMetaAddress;
  readonly disposableBuffers: readonly Uint8Array[];
} {
  // Two fresh CSPRNG secp256k1 compressed pubkeys via SDK generateEphemeralKeyPair;
  // private scalars are never stored or returned.
  const spendKey = generateEphemeralKeyPair(SCHEME_CANONICAL);
  const viewKey = generateEphemeralKeyPair(SCHEME_CANONICAL);

  const metaAddress: CanonicalMetaAddress = {
    scheme: SCHEME_CANONICAL,
    spendingPubKey: spendKey.publicKey as CanonicalMetaAddress['spendingPubKey'],
    viewingPubKey: viewKey.publicKey as CanonicalMetaAddress['viewingPubKey'],
  };

  return {
    metaAddress,
    disposableBuffers: [],
  };
}

export function deriveStealthReceivePreview(
  existingMeta?: CanonicalMetaAddress
): StealthPreviewState {
  const metaAddress = existingMeta ?? createEphemeralCanonicalMetaAddress().metaAddress;
  const ephemeral = generateEphemeralKeyPair(SCHEME_CANONICAL);
  const derived = deriveStealthAddress(metaAddress, ephemeral, SCHEME_CANONICAL);

  const viewTag =
    typeof derived.announcement.viewTag === 'number'
      ? `0x${derived.announcement.viewTag.toString(16).padStart(2, '0')}`
      : String(derived.announcement.viewTag);

  return {
    schemeId: SCHEME_CANONICAL,
    metaAddress,
    ephemeralPubKey: String(derived.announcement.ephemeralPubKey),
    stealthAddress: String(derived.stealthAddress),
    viewTagHex: viewTag,
    boundaryNote:
      'Local preview only (SCHEME_CANONICAL). No ERC-5564 announcement, no RelaySwaps link, and no recipient registration.',
    disposableBuffers: [],
  };
}
