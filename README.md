# Foldfare v2.2 · local exit planner

**How much more gas can I pay before my ppUSDT exit falls short?**

[Open Foldfare](https://foldfare.quiet-ledger-27a12e8884b5.workers.dev) · BNB Privacy Hackathon · Privacy Pools v2 · Private Payments, Swaps, and Yield

This walkthrough uses the [live planner](https://foldfare.quiet-ledger-27a12e8884b5.workers.dev/) with the Dec 18 replay. Watch the [v2.2 demo video (1:20, 1080p60)](https://youtu.be/qrNa0C-SetM).

[![A 42.5 ppUSDT balance leaves 0.0780 USDT for extra gas. Break-even is 17.9879 ppUSDT. The table compares public SDK quotes with the model.](docs/evidence/desktop-1440-425-planner.png)](https://foldfare.quiet-ledger-27a12e8884b5.workers.dev/)

See the receipts for [10 shares](docs/evidence/desktop-1440-10-short.png) and [100 shares](docs/evidence/desktop-1440-100-covered.png), or open the [mobile planner](docs/evidence/mobile-360-reflow.png) and [mobile reviewer slip](docs/evidence/mobile-390-slip.png).

## One exit decision

1. **Enter 42.5 ppUSDT** in the Dec 18 replay, with Sep 4 as the entry date. At block `140008501`, the model leaves **+0.0780 USDT** for additional costs before the BNB swap. The break-even estimate is **17.9879 ppUSDT**. Expand **Exact break-even** for `17.987903699891294711`. The underlined number applies that exact balance. **Undo** restores 42.5.
2. **Set Extra gas to 0.08 USDT**. The model now falls **0.0020 USDT short**. Enter only costs paid separately from the relay fee. These are rounded estimates.
3. **Compare the public quotes**. Refresh public data to fetch 10 and 100 ppUSDT together. Check the block and timestamp in **SDK quoteWithdraw**. For each size the SDK redeems the shares left after its own indicative relay fee and a 30 bp buffer. The model column uses one flat fee. Both columns show pre-BNB-swap USDT before extra gas. Expand the exact quotes to see gross redemption, fees and post-buffer values. A failed refresh cannot make the replay or an older snapshot current. No quote is requested for 42.5.
4. **Use your own numbers locally**. A custom relay fee in ppUSDT replaces the higher of the two public estimates. An actual entry cost in USDT replaces the date-based principal. Both overrides stay fixed across **Compare balances** and break-even. Clear an override to restore its estimate. Changing the plan clears prior proof results.

## Reproduce the result

Use token units. For balance Q, exit rate R (USDT per share), relay fee F (shares) and extra gas G (USDT), net proceeds are `(0.997 × Q − F) × R − G`. Subtract the entry principal once to obtain the remaining headroom. A negative result is the shortfall. The SDK uses a whole atomic-share buffer rounded down. The model retains the full fraction until the final calculation.

With entry rate E, principal is `Q × E` and break-even is `(F × R + G) / (0.997 × R − E)`. A nonpositive denominator gives no upward crossing. With a fixed entry total C, break-even is `(F × R + G + C) / (0.997 × R)`. Round the threshold up to an atomic share and the signed profit down to an atomic USDT. The planner accepts 1–100,000 ppUSDT with up to 18 decimals. Between observed UTC dates it shows both bounds and interpolates linearly without extrapolation. The 10-share minimum applies to new deposits.

**Reviewer copy** defaults to route and block only. For independent profit calculation, opt into quantity, reference, relay fee, calculation assumptions, extra gas and exit rate. Assumptions include any actual entry total. Add delta to compare the result. Divide atomic quantities and rates by `10^18` before using the formula. The offline verifier checks disclosed fields against the shared root. Missing inputs leave profit recalculation unavailable. **Save private JSON** includes all plan inputs and any completed checks. Keep that file private.

## Separate example deposit check

[View the 42.5-share browser result and the fixed 10-share BNB Chain control](docs/evidence/desktop-proof-verifier.png)

1. Generate a fresh example commitment and Groth16 deposit proof for Q with `@0xbow/privacy-pools-v2-sdk@1.1.0`. The browser verifies the proof and repeats with Q increased by one atomic unit. The proof binds the example note amount only. Dates, fees and exit math remain unsigned.
2. Optionally read the live verifier. The amount is a **public signal**, so sending your proof via RPC would reveal it. Only a separate, fixed 10-share test vector and its +1 control go to `eth_call`. The browser resolves the verifier and reads its runtime bytecode with `eth_getCode` at the same block. A local EthereumJS EVM executes that code against your exact proof and +1 control. This stateless replay depends on the public RPC's response. The RPC sees your IP.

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

# Offline planner, proof and regression tests (outbound network blocked)
npm test

# Live BNB Chain mainnet + ASP + Relayer + verifier eth_call smoke check
npm run smoke:live

# List scripts, including the Chrome checks for four screen sizes
npm run
```

### Archived v1 deployed-origin verification (`2026-12-18`)

Verified on `https://foldfare.quiet-ledger-27a12e8884b5.workers.dev` (Version `076779ed-1d5b-4eff-a2cd-a820b4ab6b44`, built from commit `5703348faed46d45dd9c8d704a93c34f76b81e96`):
- **Headers (13 routes)**: `/` `200` (single CSP + single `Cache-Control: no-store`, `no-referrer`, `nosniff`, `Permissions-Policy`), `/index.html` `307→/`, `/circuits/deposit/deposit.wasm` `200 application/wasm`, `/circuits/deposit/corresponding-source.tar.gz` `200 application/gzip`, `/circuits/deposit/THIRD-PARTY-LICENSES.txt` `200 text/plain; charset=utf-8`, `/circuits/deposit/LICENSE` & `PIN.md` & `THIRD-PARTY-NOTICES.md` & `groth16_pkey.zkey` & `groth16_vkey.json` `200`, `/_headers` & unknown path `404`.
- **Chrome & Microsoft Edge**: `0` external requests on load and before clicking Check, direct browser CORS to all 3 endpoints (`bsc-rpc.publicnode.com`, `api-v2.0xbow.io`, `relayer-v2-prod-149184580131.us-east1.run.app`), `440px` receipt width with 1-line `Covered by 0.2610 USDT`, in-browser Web Worker Groth16 proving (`1,360 ms` Chrome / `1,330 ms` Edge), live `PoolVault.depositVerifier()` (`0x6096…11C9`) pinned-block `eth_call` `original proof = true; value + 1 = false` (`140026395` / `140026427`), `0px` horizontal overflow across `1440×900`/`1366×768`/`390×844`/`360×800`, `0` console/page errors, and `Clear` wipe. Real iOS Safari / WebKit (unavailable on Windows) was not tested.

## Architecture & Privacy Boundaries

- **Instant offline replay**: Opens immediately on the pinned BNB Chain block `140008501` (`2026-12-18T05:23:09Z`) and `Sep 4` public rate observation (`id 2`), comparing `10 ppUSDT` (`Short 0.0254 USDT`) against `100 ppUSDT` (`Covered by 0.2610 USDT`) after the indicative relay estimate and SDK 30 bp swap buffer.
- **Public data refresh**: Discloses origin and fixed endpoints first, fetches both `10` and `100 ppUSDT` uncommitted quotes (`commit: false`) together so user selection is not isolated, pins a single block tag with before/after block-hash parity, reads `PoolVault.depositVerifier()` dynamically, and enforces a 60-second freshness window.
- **Groth16 deposit proof Worker**: Runs `@0xbow/privacy-pools-v2-sdk` `Groth16Prover`, `ProofService` (no logger injected), and `formatForChain` in a same-origin Web Worker with `singleThread: true` after verifying SHA-256 hashes of `deposit.wasm`, `groth16_pkey.zkey`, and raw `groth16_vkey.json` bytes at runtime.
- **Selective disclosure (`Reviewer copy`)**: Builds a salted SHA-256 16-leaf Merkle tree (v2 format, with v1 verification support) disclosing `route` and `block` by default (omitting share amount, fee, buffer, delta, unselected salts, and Groth16 proofs) with an offline root/path verifier.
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

The unsigned plan does not establish ownership, ASP membership, withdrawal eligibility, liquidity or final BNB output. No funds move.
