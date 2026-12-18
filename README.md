# Foldfare

**Can my ppUSDT gains cover the relay estimate and swap buffer before BNB conversion?**

- **Live app**: https://foldfare.quiet-ledger-27a12e8884b5.workers.dev (Cloudflare Workers Static Assets, Version `076779ed-1d5b-4eff-a2cd-a820b4ab6b44`, commit `5703348`)
- **80s live demo**: https://youtu.be/C4EiRdWHVRw (1080p60 CFR, captured strictly from the live app)
- **Track**: BNB Privacy Hackathon — Privacy Pools v2 (`Private Payments, Swaps, and Yield`)

![Foldfare showing 10 ppUSDT short 0.0254 USDT after unfolding the 30 bp swap buffer](docs/evidence/desktop-1440-10-short.png)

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

# Offline T01-T60 + regression unit tests (77/77, outbound network blocked)
npm test

# Live BNB Chain mainnet + ASP + Relayer + verifier eth_call smoke check
npm run smoke:live

# Headless Chrome CDP E2E (4 viewports, real Worker Groth16 + live verifier, mid-proof Clear + BFCache wipe)
npm run e2e:cdp
```

### Deployed-Origin Verification (`2026-12-18`)

Verified on `https://foldfare.quiet-ledger-27a12e8884b5.workers.dev` (Version `076779ed-1d5b-4eff-a2cd-a820b4ab6b44`, built from audited commit `5703348faed46d45dd9c8d704a93c34f76b81e96`):
- **Headers (13 routes)**: `/` `200` (single CSP + single `Cache-Control: no-store`, `no-referrer`, `nosniff`, `Permissions-Policy`), `/index.html` `307→/`, `/circuits/deposit/deposit.wasm` `200 application/wasm`, `/circuits/deposit/corresponding-source.tar.gz` `200 application/gzip`, `/circuits/deposit/THIRD-PARTY-LICENSES.txt` `200 text/plain; charset=utf-8`, `/circuits/deposit/LICENSE` & `PIN.md` & `THIRD-PARTY-NOTICES.md` & `groth16_pkey.zkey` & `groth16_vkey.json` `200`, `/_headers` & unknown path `404`.
- **Chrome & Microsoft Edge CDP (`L01`)**: `0` external requests on load and before clicking Check, direct browser CORS to all 3 endpoints (`bsc-rpc.publicnode.com`, `api-v2.0xbow.io`, `relayer-v2-prod-149184580131.us-east1.run.app`), `440px` receipt width with 1-line `Covered by 0.2610 USDT`, in-browser Web Worker Groth16 proving (`1,360 ms` Chrome / `1,330 ms` Edge), live `PoolVault.depositVerifier()` (`0x6096…11C9`) pinned-block `eth_call` `original proof = true; value + 1 = false` (`140026395` / `140026427`), `0px` horizontal overflow across `1440×900`/`1366×768`/`390×844`/`360×800`, `0` console/page errors, and T58 `Clear` wipe. Real iOS Safari / WebKit (unavailable on Windows) remains **UNVERIFIED**.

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

This combined application is licensed under **GPL-3.0-only** (`LICENSE`), while upstream `packages/circuits` (`0xbow-io/privacy-pools-v2-monorepo`) and `circomlib@2.0.5` are credited under **GPL-3.0-or-later** (see `THIRD-PARTY-NOTICES.md`, `public/circuits/deposit/THIRD-PARTY-LICENSES.txt`, and `public/circuits/deposit/PIN.md`). Same-origin corresponding circuit source is distributed directly at `public/circuits/deposit/corresponding-source.tar.gz` (SHA-256 verified at build time; `deposit.wasm`, `groth16_pkey.zkey`, and raw `groth16_vkey.json` are verified at both build time and runtime); the companion release repository is `https://github.com/janitestkr-collab/foldfare-privacy-pools`. No `BUSL-1.1` Solidity contract source files are included.

## Scope

Examples compare pre-swap USDT value using an indicative relay fee and SDK buffer. Execution, liquidity and final BNB output are untested.
The BNB Chain verifier checks a sample deposit proof by read-only call. No funds move, and no ASP membership or payment is claimed.
