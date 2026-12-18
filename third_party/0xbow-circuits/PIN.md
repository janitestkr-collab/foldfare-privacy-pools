# Upstream Circuit Pin & Corresponding Source

- **Upstream Repository:** `https://github.com/0xbow-io/privacy-pools-v2-monorepo`
- **Pinned Commit:** `61fac03acd1fc306164ddc234f7fac4147d04493`
- **Upstream Circuit Package License:** `GPL-3.0-or-later` (`packages/circuits/package.json`)
- **Combined Foldfare Application License:** `GPL-3.0-only` (`LICENSE`)
- **Same-Origin Corresponding Circuit Source Archive (GPLv3 §6(d)):** `./corresponding-source.tar.gz` (`862,594` bytes, deterministic ustar/gzip with `mtime=0`, `uid=0`, `gid=0`, `SHA-256: 83b870e7de60190ac4159e3f13336ba8c2f018dd2052b77aae4a1c6303ae12ea`)
- **Full Bundled Dependency License Bundle:** `./THIRD-PARTY-LICENSES.txt`
- **Companion Release Repository (published post-audit):** `https://github.com/janitestkr-collab/foldfare-privacy-pools`

## Buildable Source Layout (`third_party/0xbow-circuits/` & `corresponding-source.tar.gz`)

- `0xbow-circuits/deposit.circom` ← `packages/circuits/circuits/deposit.circom`
- `0xbow-circuits/templates/Deposit.circom` ← `packages/circuits/circuits/templates/Deposit.circom`
- `0xbow-circuits/package.json` ← `packages/circuits/package.json` (`GPL-3.0-or-later`)
- `0xbow-circuits/circomlib/` ← exact imported circuits from `circomlib@2.0.5` (`GPL-3.0-or-later`, see `circomlib/LICENSE`):
  - `circomlib/LICENSE`
  - `circomlib/circuits/poseidon.circom`
  - `circomlib/circuits/poseidon_constants.circom`
  - `circomlib/circuits/bitify.circom`
  - `circomlib/circuits/comparators.circom`
  - `circomlib/circuits/aliascheck.circom`
  - `circomlib/circuits/compconstant.circom`
  - `circomlib/circuits/binsum.circom`

## Rebuilding the Deposit Circuit Locally

From the same-origin archive (`corresponding-source.tar.gz`) with Circom `2.2.3` installed (matching `pragma circom 2.2.3` in `deposit.circom`):

```bash
tar -xzf corresponding-source.tar.gz
circom 0xbow-circuits/deposit.circom \
  -l 0xbow-circuits \
  --r1cs --wasm --sym \
  -o build/deposit
```

Or directly from a repository checkout (`third_party/0xbow-circuits/`):

```bash
circom third_party/0xbow-circuits/deposit.circom \
  -l third_party/0xbow-circuits \
  --r1cs --wasm --sym \
  -o build/deposit
```

To inspect or reproduce Groth16 proving/verification keys against a Powers of Tau file, see upstream `packages/circuits/package.json` (`circomkit` + `snarkjs@0.7.5`). The shipped binary artifacts below are redistributed unmodified from the pinned upstream commit and verified by SHA-256 at runtime.

## Shipped Circuit Binaries & Corresponding Source Archive (`public/circuits/deposit/`)

| File | Size (bytes) | SHA-256 |
| --- | ---: | --- |
| `deposit.wasm` | 2,337,270 | `833e7b3c44a900a95496009a36284e11f57ba0385fab6b63f92075750817550a` |
| `groth16_pkey.zkey` | 1,234,244 | `e6fb5283c7b7511b0422a773d9f054925969e47e8ddf55a6b38b590c951a73a4` |
| `groth16_vkey.json` | 3,741 | `923f71ca381d6f8ee07c18807f738c4b2617494388efc4b1f914c3253f01da86` |
| `corresponding-source.tar.gz` | 862,594 | `83b870e7de60190ac4159e3f13336ba8c2f018dd2052b77aae4a1c6303ae12ea` |
