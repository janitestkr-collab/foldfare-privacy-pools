import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { gzipSync } from 'node:zlib';

const REPO_ROOT = process.cwd();
const CIRCUITS_SRC_DIR = join(REPO_ROOT, 'third_party/0xbow-circuits');
const OUT_TAR_GZ = join(REPO_ROOT, 'public/circuits/deposit/corresponding-source.tar.gz');
const OUT_LICENSES_TXT = join(REPO_ROOT, 'public/circuits/deposit/THIRD-PARTY-LICENSES.txt');

function walkCircuitSources(dir, relPrefix = '') {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const rel = relPrefix ? posix.join(relPrefix, name) : name;
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkCircuitSources(full, rel));
    } else if (rel !== 'PIN.md') {
      out.push({ full, tarPath: posix.join('0xbow-circuits', rel) });
    }
  }
  return out;
}

function makeUstarHeader(tarPath, size) {
  const header = Buffer.alloc(512, 0);
  const nameBytes = Buffer.from(tarPath, 'utf8');
  if (nameBytes.length > 100) {
    throw new Error(`Path exceeds POSIX ustar 100-byte limit: ${tarPath}`);
  }
  nameBytes.copy(header, 0);
  header.write('0000644\0', 100, 'ascii');
  header.write('0000000\0', 108, 'ascii'); // uid = 0
  header.write('0000000\0', 116, 'ascii'); // gid = 0
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
  header.write('00000000000\0', 136, 'ascii'); // mtime = 0 (1970-01-01T00:00:00Z)
  header.write('        ', 148, 'ascii');
  header.write('0', 156, 'ascii'); // regular file
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  header.write('0000000\0', 329, 'ascii');
  header.write('0000000\0', 337, 'ascii');

  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += header[i];
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return header;
}

export function buildDeterministicCorrespondingSourceTarGz(srcRoot = CIRCUITS_SRC_DIR) {
  const files = walkCircuitSources(srcRoot).sort((a, b) =>
    a.tarPath < b.tarPath ? -1 : a.tarPath > b.tarPath ? 1 : 0
  );
  const chunks = [];
  for (const f of files) {
    const data = readFileSync(f.full);
    chunks.push(makeUstarHeader(f.tarPath, data.length));
    chunks.push(data);
    const rem = data.length % 512;
    if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  const tarBuf = Buffer.concat(chunks);
  const gzBuf = gzipSync(tarBuf, { level: 9 });
  // Deterministic RFC 1952 gzip header: MTIME = 0, OS = Unix (3)
  gzBuf[4] = 0;
  gzBuf[5] = 0;
  gzBuf[6] = 0;
  gzBuf[7] = 0;
  gzBuf[9] = 3;
  return { gzBuf, fileCount: files.length, files: files.map((f) => f.tarPath) };
}

function buildThirdPartyLicensesText(tarSha) {
  const lock = JSON.parse(readFileSync(join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  const lockEntries = Object.entries(lock.packages).filter(
    ([p, v]) => p.startsWith('node_modules/') && !v.dev
  );

  const seen = new Map();
  for (const [p] of lockEntries) {
    const absDir = join(REPO_ROOT, p);
    const pkgJsonPath = join(absDir, 'package.json');
    if (!existsSync(pkgJsonPath)) continue;
    const pj = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    const key = `${pj.name}@${pj.version}`;
    if (seen.has(key)) continue;

    const dirFiles = readdirSync(absDir);
    const licFile =
      dirFiles.find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f)) ||
      dirFiles.find((f) => /^(licen[cs]e|copying|notice)/i.test(f)) ||
      null;
    const licText = licFile
      ? readFileSync(join(absDir, licFile), 'utf8').replace(/\r\n/g, '\n').trim()
      : '';
    const author =
      typeof pj.author === 'string'
        ? pj.author
        : pj.author && typeof pj.author === 'object'
          ? [pj.author.name, pj.author.email ? `<${pj.author.email}>` : ''].filter(Boolean).join(' ')
          : '';
    const license =
      typeof pj.license === 'string'
        ? pj.license
        : pj.license?.type ||
          (Array.isArray(pj.licenses)
            ? pj.licenses.map((l) => l.type).join(' OR ')
            : 'UNSPECIFIED');
    const homepage =
      pj.homepage ||
      (typeof pj.repository === 'string' ? pj.repository : pj.repository?.url || '');

    seen.set(key, {
      key,
      name: pj.name,
      version: pj.version,
      license,
      author,
      homepage,
      licFile,
      licText,
    });
  }

  const sortedPkgs = [...seen.values()].sort((a, b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  );

  const gplFullText = readFileSync(join(REPO_ROOT, 'public/circuits/deposit/LICENSE'), 'utf8')
    .replace(/\r\n/g, '\n')
    .trim();
  const apachePkg = sortedPkgs.find((p) => p.license === 'Apache-2.0' && p.licText.length > 5000);
  const mplPkg = sortedPkgs.find((p) => p.license === 'MPL-2.0' && p.licText.length > 5000);

  const lines = [
    'FOLDFARE — THIRD-PARTY SOFTWARE LICENSES AND COPYRIGHT NOTICES',
    '==============================================================',
    '',
    'Combined application license: GNU General Public License v3.0 only (GPL-3.0-only).',
    'Upstream 0xbow Privacy Pools v2 circuits & circomlib@2.0.5: GPL-3.0-or-later.',
    'Same-origin corresponding circuit source archive: ./corresponding-source.tar.gz',
    `Same-origin corresponding circuit source SHA-256: ${tarSha}`,
    'Full GPL-3.0 license text: ./LICENSE (and Appendix A below).',
    '',
    `This file contains exact installed versions, copyright lines, and verbatim license texts for all ${sortedPkgs.length}`,
    'non-dev runtime dependencies recorded in package-lock.json (covering both the main browser bundle',
    'and the same-origin Groth16 Web Worker, including viem, ox, ffjavascript@0.2.63 & 0.3.x, snarkjs,',
    'circomlibjs, @0xbow/privacy-pools-v2-sdk, browser polyfills, @noble/*, @scure/*, @zk-kit/*,',
    '@ethereumjs/*, abitype, and zod).',
    '',
    '------------------------------------------------------------------------',
    `TABLE OF CONTENTS — INSTALLED RUNTIME DEPENDENCIES (${sortedPkgs.length} PACKAGES)`,
    '------------------------------------------------------------------------',
  ];

  for (const pkg of sortedPkgs) {
    lines.push(`  - ${pkg.key} (${pkg.license})`);
  }

  lines.push(
    '',
    '========================================================================',
    'SECTION 1: PACKAGE COPYRIGHT NOTICES AND VERBATIM LICENSE TEXTS',
    '========================================================================',
    ''
  );

  for (const pkg of sortedPkgs) {
    lines.push('------------------------------------------------------------------------');
    lines.push(`Package: ${pkg.name}@${pkg.version}`);
    lines.push(`License: ${pkg.license}`);
    if (pkg.author) lines.push(`Author/Copyright metadata: ${pkg.author}`);
    if (pkg.homepage) lines.push(`Source/Homepage: ${pkg.homepage}`);
    if (pkg.licFile) lines.push(`Upstream license file: ${pkg.licFile}`);
    lines.push('');

    if (pkg.licText) {
      if (pkg.licText.length > 4500 && /GNU GENERAL PUBLIC LICENSE/i.test(pkg.licText)) {
        const copyrightLines = pkg.licText.split('\n').filter((l) => /copyright/i.test(l));
        for (const cl of copyrightLines) lines.push(cl.trim());
        lines.push('');
        lines.push(
          '[Full verbatim GNU General Public License Version 3 text is included in Appendix A below and at ./LICENSE.]'
        );
      } else if (
        pkg.licText.length > 4500 &&
        /Apache License/i.test(pkg.licText) &&
        /Version 2\.0/i.test(pkg.licText)
      ) {
        const copyrightLines = pkg.licText.split('\n').filter((l) => /copyright/i.test(l));
        for (const cl of copyrightLines) lines.push(cl.trim());
        lines.push('');
        lines.push('[Full verbatim Apache License Version 2.0 text is included in Appendix B below.]');
      } else if (
        pkg.licText.length > 4500 &&
        /Mozilla Public License Version 2\.0/i.test(pkg.licText)
      ) {
        lines.push(
          '[Full verbatim Mozilla Public License Version 2.0 text is included in Appendix C below.]'
        );
      } else {
        lines.push(pkg.licText);
      }
    } else {
      lines.push(
        `Upstream npm package declared "license": "${pkg.license}" in package.json without a bundled LICENSE file.`
      );
      if (/MIT/i.test(pkg.license)) {
        lines.push('[Full verbatim MIT License permission text is included in Appendix D below.]');
      } else if (/GPL-3/i.test(pkg.license)) {
        lines.push(
          '[Full verbatim GNU General Public License Version 3 text is included in Appendix A below and at ./LICENSE.]'
        );
      } else if (/Apache-2\.0/i.test(pkg.license)) {
        lines.push('[Full verbatim Apache License Version 2.0 text is included in Appendix B below.]');
      }
    }
    lines.push('');
  }

  lines.push(
    '========================================================================',
    'APPENDIX A: VERBATIM GNU GENERAL PUBLIC LICENSE, VERSION 3',
    '========================================================================',
    '',
    gplFullText,
    ''
  );

  if (apachePkg) {
    lines.push(
      '========================================================================',
      'APPENDIX B: VERBATIM APACHE LICENSE, VERSION 2.0',
      '========================================================================',
      '',
      apachePkg.licText,
      ''
    );
  }

  if (mplPkg) {
    lines.push(
      '========================================================================',
      'APPENDIX C: VERBATIM MOZILLA PUBLIC LICENSE, VERSION 2.0',
      '========================================================================',
      '',
      mplPkg.licText,
      ''
    );
  }

  lines.push(
    '========================================================================',
    'APPENDIX D: STANDARD MIT LICENSE TEXT',
    '========================================================================',
    '',
    'Permission is hereby granted, free of charge, to any person obtaining a copy',
    'of this software and associated documentation files (the "Software"), to deal',
    'in the Software without restriction, including without limitation the rights',
    'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell',
    'copies of the Software, and to permit persons to whom the Software is',
    'furnished to do so, subject to the following conditions:',
    '',
    'The above copyright notice and this permission notice shall be included in all',
    'copies or substantial portions of the Software.',
    '',
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
    'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
    'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
    'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
    'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
    'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE',
    'SOFTWARE.',
    ''
  );

  return { content: lines.join('\n'), packageCount: sortedPkgs.length };
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const { gzBuf, fileCount } = buildDeterministicCorrespondingSourceTarGz();
  writeFileSync(OUT_TAR_GZ, gzBuf);
  const tarSha = createHash('sha256').update(gzBuf).digest('hex');

  const { content, packageCount } = buildThirdPartyLicensesText(tarSha);
  writeFileSync(OUT_LICENSES_TXT, content, 'utf8');
  const licSha = createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex');

  console.log(
    JSON.stringify(
      {
        correspondingSource: {
          path: 'public/circuits/deposit/corresponding-source.tar.gz',
          bytes: gzBuf.length,
          fileCount,
          sha256: tarSha,
        },
        thirdPartyLicenses: {
          path: 'public/circuits/deposit/THIRD-PARTY-LICENSES.txt',
          bytes: Buffer.byteLength(content, 'utf8'),
          packageCount,
          sha256: licSha,
        },
      },
      null,
      2
    )
  );
}
