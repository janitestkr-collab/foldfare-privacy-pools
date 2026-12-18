# Third-Party Notices

This repository is licensed under the GNU General Public License v3.0 only (`GPL-3.0-only`, see `LICENSE`) to remain fully compatible with the redistributed Privacy Pools v2 deposit circuit artifacts.

## 1. 0xbow Privacy Pools v2 Circuits (`GPL-3.0-only`)

- **Upstream repository:** `https://github.com/0xbow-io/privacy-pools-v2-monorepo`
- **Pinned commit:** `61fac03acd1fc306164ddc234f7fac4147d04493`
- **License:** GNU General Public License v3.0 (verbatim copy in `LICENSE` and `public/circuits/deposit/LICENSE`)
- **Redistributed files:**
  - `public/circuits/deposit/deposit.wasm` (`SHA-256: 833e7b3c44a900a95496009a36284e11f57ba0385fab6b63f92075750817550a`, 2,337,270 bytes)
  - `public/circuits/deposit/groth16_pkey.zkey` (`SHA-256: e6fb5283c7b7511b0422a773d9f054925969e47e8ddf55a6b38b590c951a73a4`, 1,234,244 bytes)
  - `public/circuits/deposit/groth16_vkey.json` (`SHA-256: 923f71ca381d6f8ee07c18807f738c4b2617494388efc4b1f914c3253f01da86`, 3,741 bytes)
  - `third_party/0xbow-circuits/Deposit.circom` (corresponding template source from `packages/circuits/circuits/templates/Deposit.circom`)
  - `third_party/0xbow-circuits/entry/deposit.circom` (entry source from `packages/circuits/circuits/deposit.circom`)
- **Modifications:** None. Files are redistributed unmodified and verified by SHA-256 at runtime before proof generation or verification.

## 2. `@0xbow/privacy-pools-v2-sdk@1.1.0` (`MIT`)

- **Source:** npm registry `@0xbow/privacy-pools-v2-sdk@1.1.0`
- **License:** MIT
- **Notes:** Used for Privacy Pools v2 read-only router quotes, relayer swap quotes, zap approval reads, stealth address derivation (`./stealth`), Groth16 proof generation/verification, and chain formatting. No `BUSL-1.1` Solidity contract source files are copied or redistributed in this repository; on-chain reads use minimal standard ABI fragments only.

## 3. Browser Polyfills (`MIT`)

- `buffer@6.0.3` — MIT
- `process@0.11.10` — MIT
- `events@3.3.0` — MIT
- `assert@2.1.0` — MIT
