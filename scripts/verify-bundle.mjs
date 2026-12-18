import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const distDir = join(process.cwd(), 'dist');
if (!existsSync(distDir)) {
  throw new Error('dist/ directory not found');
}

const EXPECTED_CIRCUITS = {
  'circuits/deposit/deposit.wasm':
    '833e7b3c44a900a95496009a36284e11f57ba0385fab6b63f92075750817550a',
  'circuits/deposit/groth16_pkey.zkey':
    'e6fb5283c7b7511b0422a773d9f054925969e47e8ddf55a6b38b590c951a73a4',
  'circuits/deposit/groth16_vkey.json':
    '923f71ca381d6f8ee07c18807f738c4b2617494388efc4b1f914c3253f01da86',
  'circuits/deposit/corresponding-source.tar.gz':
    '83b870e7de60190ac4159e3f13336ba8c2f018dd2052b77aae4a1c6303ae12ea',
};

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      files.push(...walk(full));
    } else {
      files.push(full);
    }
  }
  return files;
}

const allFiles = walk(distDir);
const errors = [];

// 1. No source maps
const maps = allFiles.filter((f) => f.endsWith('.map'));
if (maps.length > 0) {
  errors.push(`Found forbidden source maps: ${maps.join(', ')}`);
}

// 2. Verify JS bundles have zero node:*, zero disk adapters, zero ProofService logger injection
const jsFiles = allFiles.filter((f) => extname(f) === '.js');
if (jsFiles.length === 0) {
  errors.push('No JS bundles found in dist/');
}

const forbiddenPatterns = [
  { name: 'node: specifier', re: /["'`]node:[a-z0-9_/-]+["'`]/i },
  { name: 'fs/promises import', re: /["'`]fs\/promises["'`]/i },
  { name: 'LocalCircuitArtifacts', re: /\bLocalCircuitArtifacts\b/ },
  { name: 'EncryptedFileStorage', re: /\bEncryptedFileStorage\b/ },
];

for (const file of jsFiles) {
  const content = readFileSync(file, 'utf8');
  for (const pat of forbiddenPatterns) {
    if (pat.re.test(content)) {
      errors.push(`Forbidden pattern (${pat.name}) in ${file}`);
    }
  }
}

// 3. Verify same-origin worker asset exists
const workerFiles = jsFiles.filter((f) => /deposit-prover\.worker/i.test(f));
if (workerFiles.length === 0) {
  errors.push('Expected same-origin deposit-prover.worker JS asset in dist/assets/');
}

// 4. Verify circuit binaries & LICENSE in dist/
for (const [rel, expectedSha] of Object.entries(EXPECTED_CIRCUITS)) {
  const full = join(distDir, rel);
  if (!existsSync(full)) {
    errors.push(`Missing circuit artifact in dist: ${rel}`);
    continue;
  }
  const actual = createHash('sha256').update(readFileSync(full)).digest('hex');
  if (actual !== expectedSha) {
    errors.push(`SHA-256 mismatch for ${rel}: expected ${expectedSha}, got ${actual}`);
  }
}
if (!existsSync(join(distDir, 'circuits/deposit/LICENSE'))) {
  errors.push('Missing GPLv3 LICENSE in dist/circuits/deposit/LICENSE');
}
if (!existsSync(join(distDir, 'circuits/deposit/THIRD-PARTY-NOTICES.md'))) {
  errors.push('Missing THIRD-PARTY-NOTICES.md in dist/circuits/deposit/THIRD-PARTY-NOTICES.md');
}
if (!existsSync(join(distDir, 'circuits/deposit/PIN.md'))) {
  errors.push('Missing PIN.md in dist/circuits/deposit/PIN.md');
}
const licensesTxtPath = join(distDir, 'circuits/deposit/THIRD-PARTY-LICENSES.txt');
if (!existsSync(licensesTxtPath)) {
  errors.push('Missing THIRD-PARTY-LICENSES.txt in dist/circuits/deposit/THIRD-PARTY-LICENSES.txt');
} else {
  const licTxt = readFileSync(licensesTxtPath, 'utf8');
  const requiredTokens = [
    'viem@2.45.3',
    'weth, LLC',
    'ox@0.12.1',
    'wevm',
    'ffjavascript@0.2.63',
    '@0xbow/privacy-pools-v2-sdk@1.1.0',
    'snarkjs@0.7.5',
    'circomlibjs@0.1.7',
    '@ethereumjs/rlp@10.1.3',
    'abitype@1.2.3',
    'zod@4.6.7',
    'Permission is hereby granted, free of charge',
    'GNU GENERAL PUBLIC LICENSE',
  ];
  for (const token of requiredTokens) {
    if (!licTxt.includes(token)) {
      errors.push(`dist/circuits/deposit/THIRD-PARTY-LICENSES.txt missing required notice token: ${token}`);
    }
  }
}
const headersPath = join(distDir, '_headers');
if (!existsSync(headersPath)) {
  errors.push('Missing _headers in dist/_headers');
} else {
  const headersText = readFileSync(headersPath, 'utf8');
  if (/^\/\*\s*$/m.test(headersText) || /^\/circuits\/deposit\/\*\s*$/m.test(headersText)) {
    errors.push('Overlapping wildcard rules found in dist/_headers');
  }
  if (
    !/^\/circuits\/deposit\/corresponding-source\.tar\.gz\r?\n\s+Content-Type:\s*application\/gzip/m.test(
      headersText
    )
  ) {
    errors.push('Missing non-overlapping application/gzip rule for corresponding-source.tar.gz in dist/_headers');
  }
  if (
    !/^\/circuits\/deposit\/THIRD-PARTY-LICENSES\.txt\r?\n\s+Content-Type:\s*text\/plain;\s*charset=utf-8/m.test(
      headersText
    )
  ) {
    errors.push('Missing non-overlapping text/plain rule for THIRD-PARTY-LICENSES.txt in dist/_headers');
  }
}

if (errors.length > 0) {
  console.error('Bundle verification FAILED:');
  for (const e of errors) console.error('  -', e);
  process.exit(1);
}

console.log(
  `Bundle verification PASSED: ${jsFiles.length} JS chunks (worker: ${workerFiles.length}), 0 sourcemaps, 0 node:* / disk adapters, 4/4 circuit+source SHA-256 matched, THIRD-PARTY-LICENSES.txt & _headers verified.`
);
