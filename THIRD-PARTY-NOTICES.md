# Third-Party Notices

This combined application repository is licensed under the GNU General Public License v3.0 only (`GPL-3.0-only`, see `LICENSE` and `public/circuits/deposit/LICENSE`) to remain compatible with the redistributed Privacy Pools v2 deposit circuit artifacts and GPLv3 cryptographic dependencies.

- **Corresponding Source:** `https://github.com/janitestkr-collab/foldfare-privacy-pools`
- **Shipped License & Notices:** `./circuits/deposit/LICENSE`, `./circuits/deposit/THIRD-PARTY-NOTICES.md`, `./circuits/deposit/PIN.md`

## 1. 0xbow Privacy Pools v2 Circuits (`GPL-3.0-or-later`)

- **Upstream repository:** `https://github.com/0xbow-io/privacy-pools-v2-monorepo`
- **Pinned commit:** `61fac03acd1fc306164ddc234f7fac4147d04493`
- **Upstream package license:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`, declared in `packages/circuits/package.json`; verbatim GPLv3 text in `LICENSE` and `public/circuits/deposit/LICENSE`)
- **Redistributed binary & verification artifacts (`public/circuits/deposit/`):**
  - `deposit.wasm` (`SHA-256: 833e7b3c44a900a95496009a36284e11f57ba0385fab6b63f92075750817550a`, 2,337,270 bytes)
  - `groth16_pkey.zkey` (`SHA-256: e6fb5283c7b7511b0422a773d9f054925969e47e8ddf55a6b38b590c951a73a4`, 1,234,244 bytes)
  - `groth16_vkey.json` (`SHA-256: 923f71ca381d6f8ee07c18807f738c4b2617494388efc4b1f914c3253f01da86`, 3,741 bytes)
- **Corresponding circuit sources (`third_party/0xbow-circuits/`):**
  - `third_party/0xbow-circuits/deposit.circom` (`packages/circuits/circuits/deposit.circom`)
  - `third_party/0xbow-circuits/templates/Deposit.circom` (`packages/circuits/circuits/templates/Deposit.circom`)
  - `third_party/0xbow-circuits/package.json` (`packages/circuits/package.json`)
- **Modifications:** None. Circuit binaries and `.circom` sources are redistributed unmodified and verified by SHA-256 at runtime before proof generation or verification.

## 2. `circomlib@2.0.5` (`GPL-3.0-or-later`)

- **Upstream repository:** `https://github.com/iden3/circomlib`
- **Version:** `2.0.5` (declared in upstream `packages/circuits/package.json`)
- **License:** GNU General Public License v3.0 or later (`GPL-3.0` in `package.json`, `GPL-3.0-or-later` file headers; copy in `third_party/0xbow-circuits/circomlib/LICENSE`)
- **Included files (`third_party/0xbow-circuits/circomlib/`):** Exact circuits imported by `Deposit.circom` (`poseidon.circom`, `poseidon_constants.circom`, `bitify.circom`, `comparators.circom`, `aliascheck.circom`, `compconstant.circom`, `binsum.circom`).

## 3. Bundled JavaScript / Cryptography Dependencies

### Direct Dependencies (`MIT`)

- `@0xbow/privacy-pools-v2-sdk@1.1.0` — `MIT` (Privacy Pools v2 read-only router quotes, relayer swap quotes, zap approval reads, stealth address derivation, Groth16 proof generation/verification, and chain formatting. No `BUSL-1.1` Solidity contract source files are copied or redistributed; on-chain reads use minimal standard ABI fragments only.)
- `buffer@6.0.3` — `MIT` (Copyright (c) Feross Aboukhadijeh and contributors)
- `process@0.11.10` — `MIT` (Copyright (c) 2013 Roman Shtylman)
- `events@3.3.0` — `MIT` (Copyright Joyent, Inc. and other Node contributors)
- `assert@2.1.0` — `MIT` (Copyright Joyent, Inc. and other Node contributors)

### Key Transitive Bundled Runtime Dependencies

- `viem@2.45.3`, `ox@0.12.1`, `@adraffy/ens-normalize@1.10.1` — `MIT`
- `@noble/curves@2.0.1` / `1.9.x`, `@noble/hashes@2.0.1` / `1.8.x`, `@noble/ciphers@2.1.1` / `1.3.0` — `MIT` (Copyright (c) Paul Miller)
- `@scure/base@1.2.6`, `@scure/bip32@1.7.0`, `@scure/bip39@1.6.0` — `MIT` (Copyright (c) Paul Miller)
- `@zk-kit/lean-imt@2.2.4`, `zod@4.6.7`, `pino@9.14.0`, `base64-js`, `ieee754`, `util@0.12.5` — `MIT`
- `snarkjs@0.7.5`, `ffjavascript@0.3.x`, `circomlibjs`, `wasmcurves@0.2.2`, `wasmbuilder@0.0.16`, `r1csfile@0.0.48`, `@iden3/binfileutils@0.0.12`, `@iden3/bigarray@0.0.2` — `GPL-3.0` (iden3 / 0KIMS)
- `web-worker@1.2.0` — `Apache-2.0`
- `secure-json-parse@4.1.1` — `BSD-3-Clause`

Permission is hereby granted, free of charge, to any person obtaining a copy of the above MIT-licensed software and associated documentation files, to deal in the software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the software, subject to the standard MIT copyright and permission notice conditions. Full license texts for all installed npm packages are retained in their upstream package distributions and `package-lock.json`.
