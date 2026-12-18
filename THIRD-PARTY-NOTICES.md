# Third-Party Notices

This combined application repository is licensed under the GNU General Public License v3.0 only (`GPL-3.0-only`, see `LICENSE` and `public/circuits/deposit/LICENSE`) to remain compatible with the redistributed Privacy Pools v2 deposit circuit artifacts and GPLv3 cryptographic dependencies.

- **Same-Origin Corresponding Circuit Source (GPLv3 §6(d)):** `./circuits/deposit/corresponding-source.tar.gz` (`862,594` bytes, deterministic ustar/gzip, `SHA-256: 83b870e7de60190ac4159e3f13336ba8c2f018dd2052b77aae4a1c6303ae12ea`)
- **Full Installed Runtime License Texts & Copyrights (197 packages):** `./circuits/deposit/THIRD-PARTY-LICENSES.txt`
- **Shipped License, Pin & Notices:** `./circuits/deposit/LICENSE`, `./circuits/deposit/THIRD-PARTY-NOTICES.md`, `./circuits/deposit/THIRD-PARTY-LICENSES.txt`, `./circuits/deposit/PIN.md`, `./circuits/deposit/corresponding-source.tar.gz`
- **Companion Release Repository (published post-audit):** `https://github.com/janitestkr-collab/foldfare-privacy-pools`

## 1. 0xbow Privacy Pools v2 Circuits (`GPL-3.0-or-later`)

- **Upstream repository:** `https://github.com/0xbow-io/privacy-pools-v2-monorepo`
- **Pinned commit:** `61fac03acd1fc306164ddc234f7fac4147d04493`
- **Upstream package license:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`, declared in `packages/circuits/package.json`; verbatim GPLv3 text in `LICENSE`, `public/circuits/deposit/LICENSE`, and `public/circuits/deposit/THIRD-PARTY-LICENSES.txt`)
- **Redistributed binary & verification artifacts (`public/circuits/deposit/`):**
  - `deposit.wasm` (`SHA-256: 833e7b3c44a900a95496009a36284e11f57ba0385fab6b63f92075750817550a`, 2,337,270 bytes)
  - `groth16_pkey.zkey` (`SHA-256: e6fb5283c7b7511b0422a773d9f054925969e47e8ddf55a6b38b590c951a73a4`, 1,234,244 bytes)
  - `groth16_vkey.json` (`SHA-256: 923f71ca381d6f8ee07c18807f738c4b2617494388efc4b1f914c3253f01da86`, 3,741 bytes)
- **Same-origin corresponding circuit source archive (`public/circuits/deposit/corresponding-source.tar.gz`):**
  - `SHA-256: 83b870e7de60190ac4159e3f13336ba8c2f018dd2052b77aae4a1c6303ae12ea` (`862,594` bytes, built deterministically from `third_party/0xbow-circuits/` with fixed `mtime=0`, `uid=0`, `gid=0`)
  - Contains `0xbow-circuits/deposit.circom`, `0xbow-circuits/templates/Deposit.circom`, `0xbow-circuits/package.json`, `0xbow-circuits/circomlib/LICENSE`, and the 7 imported `circomlib@2.0.5` circuit files.
- **Modifications:** None. Circuit binaries and `.circom` sources are redistributed unmodified. `deposit.wasm`, `groth16_pkey.zkey`, and raw `groth16_vkey.json` bytes are verified by SHA-256 at runtime before proof generation or verification (and at build time); `corresponding-source.tar.gz` is verified by SHA-256 at build time in `scripts/verify-bundle.mjs`.

## 2. `circomlib@2.0.5` (`GPL-3.0-or-later`)

- **Upstream repository:** `https://github.com/iden3/circomlib`
- **Version:** `2.0.5` (declared in upstream `packages/circuits/package.json`)
- **License:** GNU General Public License v3.0 or later (`GPL-3.0` in `package.json`, `GPL-3.0-or-later` file headers; verbatim copy in `third_party/0xbow-circuits/circomlib/LICENSE` and inside `corresponding-source.tar.gz`)
- **Included files (`third_party/0xbow-circuits/circomlib/`):** Exact circuits imported by `Deposit.circom` (`poseidon.circom`, `poseidon_constants.circom`, `bitify.circom`, `comparators.circom`, `aliascheck.circom`, `compconstant.circom`, `binsum.circom`).

## 3. Bundled JavaScript / Cryptography Runtime Dependencies

Complete exact installed versions, per-package copyright notices, and verbatim MIT / GPL-3.0 / Apache-2.0 / MPL-2.0 / BSD / ISC license texts for all 197 non-dev runtime dependencies are shipped alongside this document in **[`THIRD-PARTY-LICENSES.txt`](./THIRD-PARTY-LICENSES.txt)** (served at `./circuits/deposit/THIRD-PARTY-LICENSES.txt`).

### Direct Dependencies (`MIT`)

- `@0xbow/privacy-pools-v2-sdk@1.1.0` — `MIT` (`Copyright (c) 2025-2026 0xbow`). Privacy Pools v2 read-only router quotes, relayer swap quotes, zap approval reads, stealth address derivation, Groth16 proof generation/verification, and chain formatting. No `BUSL-1.1` Solidity contract source files are copied or redistributed; on-chain reads use minimal standard ABI fragments only.
- `buffer@6.0.3` — `MIT` (`Copyright (c) Feross Aboukhadijeh, and other contributors`)
- `process@0.11.10` — `MIT` (`Copyright (c) 2013 Roman Shtylman <shtylman@gmail.com>`)
- `events@3.3.0` — `MIT` (`Copyright Joyent, Inc. and other Node contributors`)
- `assert@2.1.0` — `MIT` (`Copyright Joyent, Inc. and other Node contributors`)

### Key Transitive Bundled Runtime Dependencies

- `viem@2.45.3` — `MIT` (`Copyright (c) 2023-present weth, LLC`)
- `ox@0.12.1` — `MIT` (`Copyright (c) 2023-present wevm`)
- `abitype@1.2.3` — `MIT` (`Copyright (c) 2022-present weth, LLC`)
- `@adraffy/ens-normalize@1.10.1` & `1.11.1` — `MIT`
- `@noble/curves@2.0.1`, `1.9.7`, `1.9.1`, `1.2.0`; `@noble/hashes@2.0.1`, `1.8.2`, `1.8.0`, `1.3.2`; `@noble/ciphers@2.1.1`, `1.3.0` — `MIT` (`Copyright (c) Paul Miller`)
- `@scure/base@1.2.6`, `@scure/bip32@1.7.0`, `@scure/bip39@1.6.0` — `MIT` (`Copyright (c) Paul Miller`)
- `@zk-kit/lean-imt@2.2.4` (`Copyright (c) 2024 Ethereum Foundation`), `@zk-kit/utils@1.4.1` — `MIT`
- `@ethereumjs/rlp@10.1.3` — `MPL-2.0`
- `zod@4.6.7` — `MIT` (`Copyright (c) 2025 Colin McDonnell`)
- `pino@9.14.0`, `base64-js@1.5.1`, `util@0.12.5`, `readable-stream@3.6.2`, `string_decoder@1.4.0`, `safe-buffer@5.2.1` — `MIT`
- `ieee754@1.2.1`, `secure-json-parse@4.1.1` — `BSD-3-Clause`
- `snarkjs@0.7.5`, `ffjavascript@0.2.63` (top-level / Web Worker / `circomlibjs`), `ffjavascript@0.3.0` (`r1csfile`), `ffjavascript@0.3.1` (`snarkjs` / `@iden3/binfileutils`), `circomlibjs@0.1.7`, `wasmcurves@0.2.2`, `wasmbuilder@0.0.16`, `r1csfile@0.0.48`, `fastfile@0.0.20`, `@iden3/binfileutils@0.0.12`, `@iden3/bigarray@0.0.2` — `GPL-3.0` (`Copyright (C) 2020 0Kims Association <https://0kims.org>` / Jordi Baylina / iden3)
- `web-worker@1.2.0`, `b4a@1.9.1` — `Apache-2.0`

### Standard MIT License Conditions

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
