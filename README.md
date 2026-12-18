# Foldfare

**Can my ppUSDT gains cover the relay estimate and swap buffer before BNB conversion?**

Foldfare is a wallet-free, read-only web client for **Privacy Pools v2 on BNB Chain (chain ID 56)** built with `@0xbow/privacy-pools-v2-sdk@1.1.0`. It compares two standard public share quantities (`10` and `100 ppUSDT`) against public historical exchange-rate observations, generates and locally verifies a sample Groth16 deposit proof inside a same-origin Web Worker (`singleThread: true`), verifies that proof and a `+1` atomic-unit negative control against the live `PoolVault.depositVerifier()` contract via read-only `eth_call`, demonstrates one-time stealth receive address derivation (`SCHEME_CANONICAL`), and exports salted SHA-256 8-leaf Merkle reviewer copies with an offline verifier.

No wallet connection, no signing, no approval transactions, and no broadcast transactions are performed.

## Quick Start

```bash
npm install --ignore-scripts
npm run dev
```

### Build & Verify

```bash
# Type-check, build production bundle (no source maps), and verify bundle/circuit SHA-256
npm run build

# Offline T01-T60 unit tests (outbound network blocked)
npm test

# Live BNB Chain mainnet + ASP + Relayer + verifier eth_call smoke check
npm run smoke:live

# Headless Chrome CDP E2E (4 viewports, real Worker Groth16 + live verifier, mid-proof Clear + BFCache wipe)
npm run e2e:cdp
```

## Architecture & Privacy Boundaries

- **Instant offline replay**: Opens immediately on the pinned BNB Chain block `140008501` (`2026-12-18T05:23:09Z`) and `Sep 4` public rate observation (`id 2`), comparing `10 ppUSDT` (`Short 0.0254 USDT`) against `100 ppUSDT` (`Covered by 0.2610 USDT`) after the indicative relay estimate and SDK 30 bp swap buffer.
- **Public data refresh**: Discloses origin and fixed endpoints first, fetches both `10` and `100 ppUSDT` uncommitted quotes (`commit: false`) together so user selection is not isolated, pins a single block tag with before/after block-hash parity, reads `PoolVault.depositVerifier()` dynamically, and enforces a 60-second freshness window.
- **Groth16 deposit proof Worker**: Runs `@0xbow/privacy-pools-v2-sdk` `Groth16Prover`, `ProofService` (no logger injected), and `formatForChain` in a same-origin Web Worker with `singleThread: true` after verifying SHA-256 hashes of `deposit.wasm`, `groth16_pkey.zkey`, and raw `groth16_vkey.json` bytes at runtime.
- **Selective disclosure (`Reviewer copy`)**: Builds a salted SHA-256 8-leaf Merkle tree disclosing `route` and `block` by default (omitting share amount, fee, buffer, delta, unselected salts, and Groth16 proofs) with an offline root/path verifier.
- **Session wipe (`Clear`, `pagehide`, 5-min idle, BFCache `pageshow`)**: Increments the generation lock, aborts in-flight requests, terminates the Web Worker, zeroes tracked `Uint8Array` buffers, revokes object URLs, and clears DOM outputs and inputs with zero browser storage or cookies.

## Pinned Circuit Artifacts (`public/circuits/deposit/`)

Redistributed unmodified from `0xbow-io/privacy-pools-v2-monorepo` (`packages/circuits`, upstream `GPL-3.0-or-later`) at commit `61fac03acd1fc306164ddc234f7fac4147d04493`, with buildable corresponding circuit sources and exact imported `circomlib@2.0.5` files in `third_party/0xbow-circuits/`, a deterministic same-origin source archive (`corresponding-source.tar.gz`), and deployed notices (`LICENSE`, `THIRD-PARTY-NOTICES.md`, `THIRD-PARTY-LICENSES.txt`, `PIN.md`) in `public/circuits/deposit/`:

| Artifact | Size (bytes) | SHA-256 |
| --- | ---: | --- |
| `deposit.wasm` | 2,337,270 | `833e7b3c44a900a95496009a36284e11f57ba0385fab6b63f92075750817550a` |
| `groth16_pkey.zkey` | 1,234,244 | `e6fb5283c7b7511b0422a773d9f054925969e47e8ddf55a6b38b590c951a73a4` |
| `groth16_vkey.json` | 3,741 | `923f71ca381d6f8ee07c18807f738c4b2617494388efc4b1f914c3253f01da86` |
| `corresponding-source.tar.gz` | 862,594 | `83b870e7de60190ac4159e3f13336ba8c2f018dd2052b77aae4a1c6303ae12ea` |

## License

This combined application is licensed under **GPL-3.0-only** (`LICENSE`), while upstream `packages/circuits` (`0xbow-io/privacy-pools-v2-monorepo`) and `circomlib@2.0.5` are credited under **GPL-3.0-or-later** (see `THIRD-PARTY-NOTICES.md`, `public/circuits/deposit/THIRD-PARTY-LICENSES.txt`, and `public/circuits/deposit/PIN.md`). Same-origin corresponding circuit source is distributed directly at `public/circuits/deposit/corresponding-source.tar.gz`; the companion release repository (published post-audit) is `https://github.com/janitestkr-collab/foldfare-privacy-pools`. No `BUSL-1.1` Solidity contract source files are included.

## Scope

Examples compare pre-swap USDT value using an indicative relay fee and SDK buffer. Execution, liquidity and final BNB output are untested.
The BNB Chain verifier checks a sample deposit proof by read-only call. No funds move, and no ASP membership or payment is claimed.
