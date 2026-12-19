import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const DIST_DIR = resolve(process.cwd(), 'dist');
const EVIDENCE_DIR = resolve(process.env.FOLDFARE_EVIDENCE_DIR || 'docs/evidence');
const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.gz': 'application/gzip',
};

const CSP_HEADER =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self' https://api-v2.0xbow.io https://relayer-v2-prod-149184580131.us-east1.run.app https://bsc-rpc.publicnode.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

function startStaticServer() {
  return new Promise((resolveServer) => {
    const server = createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let rel = decodeURIComponent(reqUrl.pathname);
      if (rel === '/') rel = '/index.html';
      const filePath = resolve(DIST_DIR, `.${rel}`);
      if (!filePath.startsWith(DIST_DIR) || !existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = extname(filePath);
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Security-Policy': CSP_HEADER,
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Permissions-Policy':
          'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
      });
      res.end(readFileSync(filePath));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveServer({ server, port: addr.port });
    });
  });
}

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (existsSync(p)) return p;
  }
  throw new Error('No Chrome/Edge binary found.');
}

class CDPClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id) {
        const slot = this.pending.get(msg.id);
        if (slot) {
          this.pending.delete(msg.id);
          if (msg.error) slot.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else slot.resolve(msg.result);
        }
      } else if (msg.method) {
        const list = this.listeners.get(msg.method) || [];
        for (const fn of list) fn(msg.params);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolveCmd, rejectCmd) => {
      this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page exception: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`
      );
    }
    return res.result?.value;
  }
}

async function waitForWs(port) {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for Chrome CDP endpoint');
}

async function waitForCondition(cdp, expr, timeoutMs = 45_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await cdp.eval(expr);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for condition: ${expr}`);
}

async function capturePng(cdp, filename, fullPage = false) {
  if (process.env.SKIP_SCREENSHOTS === '1') return;
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: fullPage,
  });
  writeFileSync(join(EVIDENCE_DIR, filename), Buffer.from(data, 'base64'));
}

async function main() {
  if (process.env.SKIP_SCREENSHOTS !== '1') {
    mkdirSync(EVIDENCE_DIR, { recursive: true });
  }
  const { server, port } = await startStaticServer();
  const baseUrl = `http://127.0.0.1:${port}/`;
  const debugPort = 9222 + Math.floor(Math.random() * 500);
  const userDataDir = mkdtempSync(join(tmpdir(), 'foldfare-cdp-'));
  const chromePath = findChrome();

  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-background-networking',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  let browser;
  const consoleErrors = [];
  const pageErrors = [];
  const cspViolations = [];

  try {
    const wsUrl = await waitForWs(debugPort);
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });

    const cdp = new CDPClient(ws);
    browser = cdp;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('DOM.enable');
    await cdp.send('Network.enable');
    const external = [];
    cdp.on('Network.requestWillBeSent', ({request}) => {
      if (request.url.startsWith('https:')) external.push(request);
    });

    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        consoleErrors.push(p.args.map((a) => a.value ?? a.description).join(' '));
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      pageErrors.push(p.exceptionDetails?.text || 'exception');
    });
    cdp.on('Log.entryAdded', (p) => {
      if (p.entry?.level === 'error') {
        const text = p.entry.text || '';
        if (/Content Security Policy/i.test(text)) cspViolations.push(text);
        else consoleErrors.push(text);
      }
    });

    // Helper to set viewport
    const setViewport = async (width, height, mobile = false) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: mobile ? 2 : 1,
        mobile,
      });
    };

    // 1. Desktop 1440x960 initial replay render
    await setViewport(1440, 960, false);
    await cdp.send('Page.navigate', { url: baseUrl });
    await waitForCondition(cdp, `Boolean(document.getElementById('receipt-verdict-heading'))`, 10_000);
    await new Promise((r) => setTimeout(r, 300));

    const desktopCheck = await cdp.eval(`(() => {
      const verdict = document.getElementById('receipt-verdict-heading')?.textContent?.trim();
      const rows = [...document.querySelectorAll('.receipt-row')].map(r => r.textContent.trim());
      const foldRect = document.getElementById('btn-fold-corner')?.getBoundingClientRect();
      const lastRowRect = document.querySelectorAll('.receipt-row')[3]?.getBoundingClientRect();
      const overflowX = document.documentElement.scrollWidth > window.innerWidth;
      return {
        verdict,
        rows,
        foldClearsLastRow: foldRect && lastRowRect ? foldRect.top >= lastRowRect.bottom - 2 : false,
        overflowX,
        storageCount: localStorage.length + sessionStorage.length,
        cookies: document.cookie,
      };
    })()`);
    assert.equal(desktopCheck.verdict, 'Short 0.0254 USDT');
    assert.equal(desktopCheck.foldClearsLastRow, true, 'Dog-ear fold must clear 9.9747 USDT row');
    assert.equal(desktopCheck.overflowX, false, 'No horizontal overflow at 1440px');
    assert.equal(desktopCheck.storageCount, 0);
    assert.equal(desktopCheck.cookies, '');
    await capturePng(cdp, 'desktop-1440-10-short.png', false);

    // 1b. Finding 11: Keyboard Enter on fold button keeps focus, triggers 260ms transitions, toggles twice, 0ms under reduced-motion
    await cdp.eval(`document.getElementById('btn-fold-corner').focus()`);
    const pressEnter = async () => {
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        text: '\r',
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'char',
        text: '\r',
        unmodifiedText: '\r',
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
      });
    };
    await pressEnter();
    await new Promise((r) => setTimeout(r, 80));
    const foldOpenCheck = await cdp.eval(`(() => ({
      activeId: document.activeElement?.id || '',
      expanded: document.getElementById('btn-fold-corner')?.getAttribute('aria-expanded'),
      runningAnims: document.getAnimations().length,
    }))()`);
    assert.equal(foldOpenCheck.activeId, 'btn-fold-corner', 'Fold toggle must preserve keyboard focus (Finding 11)');
    assert.equal(foldOpenCheck.expanded, 'true', 'First Enter must expand fold corner');
    assert.ok(foldOpenCheck.runningAnims > 0, 'Fold toggle must run CSS transform/opacity transitions');
    await pressEnter();
    await new Promise((r) => setTimeout(r, 60));
    const foldCloseCheck = await cdp.eval(`(() => ({
      activeId: document.activeElement?.id || '',
      expanded: document.getElementById('btn-fold-corner')?.getAttribute('aria-expanded'),
    }))()`);
    assert.equal(foldCloseCheck.activeId, 'btn-fold-corner', 'Second Enter must keep focus on fold button');
    assert.equal(foldCloseCheck.expanded, 'false', 'Second Enter must fold corner back');

    // Reset undo stack and clear synthetic keyboard focus so subsequent screenshots stay clean
    await cdp.eval(`(() => {
      document.getElementById('btn-clear-header').click();
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    })()`);
    await new Promise((r) => setTimeout(r, 150));

    // 1c. Findings 07 & D: Verify footer legal & same-origin corresponding-source links are present and reachable
    const footerInfo = await cdp.eval(`(() => {
      const links = [...document.querySelectorAll('.footer-links a')];
      return {
        hrefs: links.map(a => a.getAttribute('href')),
        texts: links.map(a => a.textContent?.trim() || ''),
      };
    })()`);
    assert.equal(footerInfo.hrefs.includes('./circuits/deposit/LICENSE'), true);
    assert.equal(footerInfo.hrefs.includes('./circuits/deposit/THIRD-PARTY-NOTICES.md'), true);
    assert.equal(footerInfo.hrefs.includes('./circuits/deposit/THIRD-PARTY-LICENSES.txt'), true);
    assert.equal(footerInfo.hrefs.includes('./circuits/deposit/PIN.md'), true);
    assert.equal(footerInfo.hrefs.includes('./circuits/deposit/corresponding-source.tar.gz'), true);
    assert.equal(footerInfo.hrefs.includes('https://github.com/janitestkr-collab/foldfare-privacy-pools'), true);
    assert.equal(
      footerInfo.texts.some((t) => /Companion Release Repo \(GitHub, post-audit\)/i.test(t)),
      true,
      'GitHub link must be labeled as companion release repo (post-audit)'
    );
    for (const rel of [
      'circuits/deposit/LICENSE',
      'circuits/deposit/THIRD-PARTY-NOTICES.md',
      'circuits/deposit/THIRD-PARTY-LICENSES.txt',
      'circuits/deposit/PIN.md',
      'circuits/deposit/corresponding-source.tar.gz',
    ]) {
      const res = await fetch(`${baseUrl}${rel}`);
      assert.equal(res.status, 200, `${rel} must be served with HTTP 200`);
    }

    // 2. Laptop 1366x768 above-the-fold check
    await setViewport(1366, 768, false);
    await new Promise((r) => setTimeout(r, 200));
    const laptopCheck = await cdp.eval(`(() => {
      const h1 = document.getElementById('hero-heading').getBoundingClientRect();
      const cta = document.getElementById('btn-primary-compare').getBoundingClientRect();
      return {
        h1Visible: h1.top >= 0 && h1.bottom <= window.innerHeight,
        ctaVisible: cta.bottom <= window.innerHeight,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      };
    })()`);
    assert.equal(laptopCheck.h1Visible, true);
    assert.equal(laptopCheck.ctaVisible, true, 'Primary CTA must fit above fold at 1366x768');
    assert.equal(laptopCheck.overflowX, false);

    // 3. Click Compare 100 shares -> Covered by 0.2610 USDT on 1 line on desktop
    await setViewport(1440, 960, false);
    await cdp.eval(`document.getElementById('btn-primary-compare').click()`);
    await new Promise((r) => setTimeout(r, 350));
    const after100 = await cdp.eval(`(() => {
      const el = document.getElementById('receipt-verdict-heading');
      const sheet = document.querySelector('.receipt-sheet');
      const range = document.createRange();
      range.selectNodeContents(el);
      return {
        text: el?.textContent?.trim(),
        lineCount: range.getClientRects().length,
        receiptWidth: sheet ? Math.round(sheet.getBoundingClientRect().width) : 0,
      };
    })()`);
    assert.equal(after100.text, 'Covered by 0.2610 USDT');
    assert.equal(after100.lineCount, 1, 'Desktop "Covered by 0.2610 USDT" must fit on 1 line');
    assert.ok(after100.receiptWidth > 0 && after100.receiptWidth <= 440, `Desktop receipt width must be <= 440px (got ${after100.receiptWidth})`);
    await capturePng(cdp, 'desktop-1440-100-covered.png', false);

    // 4. Mobile 390x844 with perforated Reviewer Slip open (Finding 10: Example · No funds move visible)
    await setViewport(390, 844, true);
    await cdp.eval(`document.getElementById('btn-toggle-slip').click()`);
    await new Promise((r) => setTimeout(r, 300));
    const mobile390 = await cdp.eval(`(() => {
      const boundary = document.getElementById('header-boundary');
      const bRect = boundary?.getBoundingClientRect();
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        slipText: document.querySelector('.reviewer-slip-band')?.textContent?.trim() || '',
        boundaryVisible: Boolean(bRect && bRect.width > 0 && bRect.height > 0 && getComputedStyle(boundary).display !== 'none'),
      };
    })()`);
    assert.equal(mobile390.overflowX, false, 'No horizontal overflow at 390px');
    assert.equal(mobile390.boundaryVisible, true, 'Example · No funds move must be visible on 390px mobile (Finding 10)');
    assert.match(mobile390.slipText, /Block 140008501/);
    assert.match(mobile390.slipText, /Amount excluded from this copy/);
    await capturePng(cdp, 'mobile-390-slip.png', false);

    // 4b. Findings 04 & B: Checking quantity formats 100 ppUSDT + separate 100000000000000000000 ppUSDT-atomic, and pre-save includes block hash
    await cdp.eval(`(() => {
      document.getElementById('drawer-reviewer').open = true;
      const qty = document.getElementById('chk-disclose-quantity');
      qty.checked = true;
      qty.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await new Promise((r) => setTimeout(r, 150));
    const slipWithQtyInfo = await cdp.eval(`(() => ({
      slipText: document.querySelector('.reviewer-slip-band')?.textContent?.trim() || '',
      presaveText: document.getElementById('reviewer-presave-preview')?.textContent?.trim() || '',
    }))()`);
    assert.equal(
      slipWithQtyInfo.slipText.includes('Amount excluded from this copy'),
      false,
      'Slip must not say Amount excluded when quantity is checked (Finding 04)'
    );
    assert.match(slipWithQtyInfo.slipText, /100 ppUSDT/, 'Slip must show human 18-decimal 100 ppUSDT (Finding B)');
    assert.match(
      slipWithQtyInfo.slipText,
      /100000000000000000000 ppUSDT-atomic/,
      'Slip must label exact atomic value with ppUSDT-atomic (Finding B)'
    );
    assert.equal(
      /100000000000000000000 ppUSDT(?!-atomic)/.test(slipWithQtyInfo.slipText),
      false,
      'Slip must never display atomic value labeled as plain ppUSDT (Finding B)'
    );
    assert.match(
      slipWithQtyInfo.presaveText,
      /Block 140008501 · 0x[0-9a-fA-F]{64}/,
      'Pre-save preview must show block number and actual JSON block hash (Finding B)'
    );
    assert.match(slipWithQtyInfo.presaveText, /100 ppUSDT \(100000000000000000000 ppUSDT-atomic\)/);
    // Uncheck quantity back to default
    await cdp.eval(`(() => {
      const qty = document.getElementById('chk-disclose-quantity');
      qty.checked = false;
      qty.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('drawer-reviewer').open = false;
    })()`);
    await new Promise((r) => setTimeout(r, 150));

    // 5. Narrow Mobile 360x800 reflow + Finding 10 mobile boundary + Finding 11 reduced-motion 0ms check
    await setViewport(360, 800, true);
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await cdp.eval(`document.getElementById('btn-toggle-slip').click()`);
    await new Promise((r) => setTimeout(r, 250));
    const mobile360 = await cdp.eval(`(() => {
      const boundary = document.getElementById('header-boundary');
      const bRect = boundary?.getBoundingClientRect();
      const bufRow = document.querySelector('.receipt-row.is-buffer-row');
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        verdict: document.getElementById('receipt-verdict-heading')?.textContent?.trim(),
        boundaryVisible: Boolean(bRect && bRect.width > 0 && bRect.height > 0 && getComputedStyle(boundary).display !== 'none'),
        reducedDuration: bufRow ? getComputedStyle(bufRow).transitionDuration : '',
      };
    })()`);
    assert.equal(mobile360.overflowX, false, 'No horizontal overflow at 360px');
    assert.equal(mobile360.verdict, 'Covered by 0.2610 USDT');
    assert.equal(mobile360.boundaryVisible, true, 'Example · No funds move must be visible on 360px mobile (Finding 10)');
    assert.equal(mobile360.reducedDuration, '0s', 'Reduced-motion must set 0s transition duration (Finding 11)');
    await capturePng(cdp, 'mobile-360-reflow.png', false);
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });

    // 6. Real Same-Origin Worker Groth16 Proof + Live BNB Chain Verifier true / value+1 false + Finding 08 & 12
    const custom = '42.123456789012345678';
    const atomic = custom.replace('.', '');
    const fee = '0.067890123456789012';
    const cost = '42.099988877766655544';
    assert.equal(await cdp.eval("document.getElementById('threshold').textContent"), '17.9879');
    assert.equal(await cdp.eval("document.getElementById('exact-threshold').textContent"), '17.987903699891294711 ppUSDT');
    assert.equal(await cdp.eval("document.querySelectorAll('#quote-rows tr').length"), 2);
    await cdp.eval(`(() => {
      for (const [id, value] of [['balance','${custom}'],['entry','2026-09-11'],['gas','0.01'],['relay-fee','${fee}'],['entry-cost','${cost}']]) {
        const input = document.getElementById(id);
        input.value = value;
        input.dispatchEvent(new Event('input'));
      }
      document.getElementById('overrides').open = true;
      document.getElementById('sensitivity').open = true;
      document.getElementById('open-proof').click();
    })()`);
    assert.equal(await cdp.eval("document.querySelectorAll('#amount-rows tr').length"), 5);
    assert.match(await cdp.eval("document.getElementById('basis').textContent"), /Interpolated/);
    for (const [w,h] of [[360,800],[390,844],[1366,768],[1440,900]]) {
      await setViewport(w,h,w < 500);
      const overflow = await cdp.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth');
      assert.equal(overflow, 0, 'Custom plan overflow at ' + w);
      console.log('Custom plan', w, 'overflow', overflow);
    }
    await cdp.eval(`(() => {
      document.getElementById('drawer-proof').open = true;
      document.getElementById('btn-generate-proof').click();
    })()`);

    await waitForCondition(
      cdp,
      `Boolean(document.getElementById('proof-results-list'))`,
      60_000
    );
    const proofCheck = await cdp.eval(`(() => ({
      text: document.getElementById('proof-results-list').textContent,
      hasUnsignedSummary: document.getElementById('drawer-proof').textContent.includes('Unsigned yield deposit summary'),
    }))()`);
    assert.match(proofCheck.text, /true \(accepted\)/);
    assert.match(proofCheck.text, /false \(tamper rejected\)/);
    assert.match(proofCheck.text, /Double-flipped G2 rejected/);
    assert.ok(proofCheck.text.includes(atomic));
    assert.equal(external.length, 0, 'Private proof generation must stay local');
    assert.equal(proofCheck.hasUnsignedSummary, false, 'Unsigned yield summary must be hidden (Finding 08)');

    // Click Check public proof on BNB Chain (live eth_call) and confirm regenerate is locked while verifying (Finding 02)
    const verifyLockState = await cdp.eval(`(() => {
      document.getElementById('btn-check-verifier').click();
      return {
        proveDisabledWhileVerifying: document.getElementById('btn-generate-proof').disabled,
      };
    })()`);
    assert.equal(verifyLockState.proveDisabledWhileVerifying, true, 'Regenerate must lock while verifying (Finding 02)');

    await waitForCondition(
      cdp,
      `document.getElementById('verifier-result-box')?.textContent || document.querySelector('#drawer-proof .is-error')?.textContent`,
      30_000
    );
    const verifierText = await cdp.eval(`document.getElementById('verifier-result-box')?.textContent || document.querySelector('#drawer-proof .is-error')?.textContent`);
    assert.ok(verifierText.includes('Local EVM · ' + custom + ' ppUSDT = true, +1 = false'), verifierText);
    const calls = external.filter(r => r.postData).map(r => JSON.parse(r.postData));
    const proofs = calls.filter(c => c.method === 'eth_call' && c.params[0].data.length > 10);
    assert.deepEqual(proofs.map(c => BigInt('0x' + c.params[0].data.slice(-128,-64))).sort(),
      [10n ** 19n, 10n ** 19n + 1n]);
    assert.ok(calls.some(c => c.method === 'eth_getCode'));
    for (const input of [custom, fee, cost]) {
      const units = BigInt(input.replace('.', ''));
      for (const value of [input, units.toString(), units.toString(16)]) assert.ok(!JSON.stringify(external).includes(value));
    }
    console.log('No custom balance, fee or entry cost in outbound requests');
    const summary = await cdp.eval(`(async () => {
      const click = HTMLAnchorElement.prototype.click;
      const create = URL.createObjectURL;
      let blob;
      try {
        HTMLAnchorElement.prototype.click = () => {};
        URL.createObjectURL = b => { blob = b; return create.call(URL, b); };
        document.getElementById('export-plan').click();
        return JSON.parse(await blob.text());
      } finally { HTMLAnchorElement.prototype.click = click; URL.createObjectURL = create; }
    })()`);
    assert.equal(summary.ppUSDT, custom);
    assert.equal(summary.actualEntryCostUsdt, cost);
    assert.equal(summary.relayPpUSDT, fee);
    assert.equal(summary.localSampleDeposit.valueAtomic, atomic);
    assert.equal(summary.verifier.localReplay.plusOneAccepted, false);
    console.log(verifierText);
    assert.match(verifierText, /pinned block \d+ \/ 0x[0-9a-fA-F]+/, 'Verifier result must show pinned hex block tag (Finding 12)');
    assert.match(verifierText, /original proof = true/);
    assert.match(verifierText, /= false/);
    await setViewport(360,800,true);
    assert.equal(await cdp.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
    await setViewport(1440,900,false);

    // Scroll proof drawer into view and capture evidence
    await cdp.eval(`document.getElementById('drawer-proof').scrollIntoView({ behavior: 'instant', block: 'start' })`);
    await new Promise((r) => setTimeout(r, 250));
    await capturePng(cdp, 'desktop-proof-verifier.png', false);
    await cdp.eval("document.getElementById('threshold').click()");
    assert.equal(await cdp.eval("document.getElementById('balance').value"), summary.breakEvenPpUSDT);
    assert.equal(await cdp.eval("document.getElementById('receipt-verdict-heading').textContent"), 'Break-even 0.0000 USDT');
    assert.equal(await cdp.eval("Boolean(document.getElementById('proof-results-list'))"), false);

    // 6b. Finding 02: Compare 100 -> Generate -> Undo during generation must cancel proof and never show 100-share proof on 10-share screen
    await cdp.eval(`(() => {
      document.getElementById('btn-clear-header').click();
    })()`);
    await new Promise((r) => setTimeout(r, 150));
    await cdp.eval(`(() => {
      document.getElementById('btn-primary-compare').click(); // -> 100
      document.getElementById('drawer-proof').open = true;
      document.getElementById('btn-generate-proof').click();
    })()`);
    await new Promise((r) => setTimeout(r, 120));
    await cdp.eval(`document.getElementById('btn-undo').click()`); // -> back to 10 while proof in flight
    await new Promise((r) => setTimeout(r, 400));
    const afterUndoProof = await cdp.eval(`(() => ({
      verdict: document.getElementById('receipt-verdict-heading')?.textContent?.trim(),
      hasProofList: Boolean(document.getElementById('proof-results-list')),
      hasCheckBtn: Boolean(document.getElementById('btn-check-verifier')),
    }))()`);
    assert.equal(afterUndoProof.verdict, 'Short 0.0254 USDT');
    assert.equal(afterUndoProof.hasProofList, false, 'Undo mid-proof must discard proof output (Finding 02)');
    assert.equal(afterUndoProof.hasCheckBtn, false, 'Undo mid-proof must remove Check button (Finding 02)');

    // 7. Stealth receive preview rotation check
    await cdp.eval(`(() => {
      document.getElementById('drawer-stealth').open = true;
      document.getElementById('btn-stealth-preview').click();
    })()`);
    const stealth1 = await waitForCondition(
      cdp,
      `document.getElementById('stealth-results-list')?.textContent || ''`,
      5_000
    );
    await cdp.eval(`document.getElementById('btn-stealth-preview').click()`);
    await new Promise((r) => setTimeout(r, 150));
    const stealth2 = await cdp.eval(`document.getElementById('stealth-results-list').textContent`);
    assert.notEqual(stealth1, stealth2, 'Stealth address must rotate on new ephemeral key');

    // 8. Reviewer copy save + offline verifier check + Finding 09 edit-clears-status & invalid-side reject
    await cdp.eval(`(() => {
      document.getElementById('drawer-reviewer').open = true;
      document.getElementById('btn-save-reviewer-copy').click();
    })()`);
    await waitForCondition(
      cdp,
      `Boolean(document.getElementById('textarea-reviewer-json')?.value?.includes('foldfare.reviewer-copy.v2'))`,
      5_000
    );
    await cdp.eval(`document.getElementById('btn-verify-reviewer-json').click()`);
    const verifyText = await waitForCondition(
      cdp,
      `document.getElementById('reviewer-verify-result')?.textContent || ''`,
      5_000
    );
    assert.match(verifyText, /Verified offline \(route, block\)/);

    // Finding 09: editing JSON immediately clears stale Verified result AND invalid sibling position fails verification
    const verifyInvalidCheck = await cdp.eval(`(async () => {
      const area = document.getElementById('textarea-reviewer-json');
      const parsed = JSON.parse(area.value);
      parsed.disclosedFields[0].siblings[0].position = 'invalid';
      area.value = JSON.stringify(parsed, null, 2);
      area.dispatchEvent(new Event('input', { bubbles: true }));
      const clearedImmediately = !document.getElementById('reviewer-verify-result');
      document.getElementById('btn-verify-reviewer-json').click();
      await new Promise((r) => setTimeout(r, 120));
      const resultText = document.getElementById('reviewer-verify-result')?.textContent || '';
      return { clearedImmediately, resultText };
    })()`);
    assert.equal(verifyInvalidCheck.clearedImmediately, true, 'Editing verify JSON must clear prior Verified banner immediately (Finding 09)');
    assert.match(verifyInvalidCheck.resultText, /Verification failed/i, 'Invalid sibling position must fail offline verification (Finding 09)');

    // 8b. Finding 01 (P0): Delayed WebCrypto digest during Save + Clear -> 0 late downloads, 0 object URLs, 0 revived inputs/ARIA
    const p0Check = await cdp.eval(`(async () => {
      document.getElementById('drawer-reviewer').open = true;
      const qty = document.getElementById('chk-disclose-quantity');
      qty.checked = true;
      qty.dispatchEvent(new Event('change', { bubbles: true }));

      const origDigest = crypto.subtle.digest.bind(crypto.subtle);
      const origCreateUrl = URL.createObjectURL.bind(URL);
      const origClick = HTMLAnchorElement.prototype.click;

      let releaseFirstDigest = null;
      let firstPaused = false;
      let urlsAfterClear = 0;
      let downloadsAfterClear = 0;
      let cleared = false;

      crypto.subtle.digest = (...args) => {
        if (!firstPaused) {
          firstPaused = true;
          return new Promise((resolve) => {
            releaseFirstDigest = () => resolve(origDigest(...args));
          });
        }
        return origDigest(...args);
      };
      URL.createObjectURL = (blob) => {
        if (cleared) urlsAfterClear += 1;
        return origCreateUrl(blob);
      };
      HTMLAnchorElement.prototype.click = function () {
        if (cleared) downloadsAfterClear += 1;
        return origClick.apply(this, arguments);
      };

      try {
        document.getElementById('btn-save-reviewer-copy').click();
        await new Promise((r) => setTimeout(r, 40));
        cleared = true;
        document.getElementById('btn-clear-header').click();
        await new Promise((r) => setTimeout(r, 40));
        if (releaseFirstDigest) releaseFirstDigest();
        await new Promise((r) => setTimeout(r, 200));

        return {
          urlsAfterClear,
          downloadsAfterClear,
          jsonArea: document.getElementById('textarea-reviewer-json')?.value || '',
          expectedRoot: document.getElementById('input-expected-root')?.value || '',
          hasSavedSummary: Boolean(document.getElementById('reviewer-saved-summary')),
          announcer: document.getElementById('sr-announcer')?.textContent || '',
        };
      } finally {
        crypto.subtle.digest = origDigest;
        URL.createObjectURL = origCreateUrl;
        HTMLAnchorElement.prototype.click = origClick;
      }
    })()`);
    assert.equal(p0Check.urlsAfterClear, 0, 'Zero late object URLs allowed after Clear (Finding 01)');
    assert.equal(p0Check.downloadsAfterClear, 0, 'Zero late downloads allowed after Clear (Finding 01)');
    assert.equal(p0Check.jsonArea, '', 'Hidden verify textarea must stay empty after Clear (Finding 01)');
    assert.equal(p0Check.expectedRoot, '', 'Hidden root input must stay empty after Clear (Finding 01)');
    assert.equal(p0Check.hasSavedSummary, false, 'Saved reviewer summary must not revive after Clear (Finding 01)');
    assert.equal(p0Check.announcer.includes('saved'), false, 'Stale saved ARIA must not appear after Clear (Finding 01)');

    // 8c. Finding E: Auto-filled verifier JSON/root/Verified clears on disclosure toggle, while manual paste stays intact
    const findingECheck = await cdp.eval(`(async () => {
      document.getElementById('btn-clear-header').click();
      await new Promise((r) => setTimeout(r, 100));
      document.getElementById('drawer-reviewer').open = true;
      const qty = document.getElementById('chk-disclose-quantity');
      qty.checked = true;
      qty.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 60));

      document.getElementById('btn-save-reviewer-copy').click();
      for (let i = 0; i < 40; i++) {
        if (document.getElementById('textarea-reviewer-json')?.value?.includes('foldfare.reviewer-copy.v2')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const savedJson = document.getElementById('textarea-reviewer-json').value;
      const savedRoot = document.getElementById('input-expected-root').value;

      document.getElementById('btn-verify-reviewer-json').click();
      for (let i = 0; i < 40; i++) {
        if (document.getElementById('reviewer-verify-result')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const verifiedBefore = document.getElementById('reviewer-verify-result')?.textContent || '';

      // Uncheck quantity -> auto-filled JSON, root, and Verified banner must clear
      const qty2 = document.getElementById('chk-disclose-quantity');
      qty2.checked = false;
      qty2.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 80));

      const afterUncheck = {
        jsonVal: document.getElementById('textarea-reviewer-json')?.value || '',
        rootVal: document.getElementById('input-expected-root')?.value || '',
        hasVerifyBox: Boolean(document.getElementById('reviewer-verify-result')),
      };

      // Manually paste the JSON + root -> verify -> toggle checkbox -> manual input must stay
      const area = document.getElementById('textarea-reviewer-json');
      const rootInp = document.getElementById('input-expected-root');
      rootInp.value = savedRoot;
      rootInp.dispatchEvent(new Event('input', { bubbles: true }));
      area.value = savedJson;
      area.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btn-verify-reviewer-json').click();
      for (let i = 0; i < 40; i++) {
        if (document.getElementById('reviewer-verify-result')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const qty3 = document.getElementById('chk-disclose-quantity');
      qty3.checked = true;
      qty3.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 80));

      const afterManualToggle = {
        jsonPreserved: document.getElementById('textarea-reviewer-json')?.value === savedJson,
        rootPreserved: document.getElementById('input-expected-root')?.value === savedRoot,
        verifyPreserved: Boolean(document.getElementById('reviewer-verify-result')),
      };

      return { verifiedBefore, afterUncheck, afterManualToggle };
    })()`);
    assert.match(findingECheck.verifiedBefore, /Verified offline \(route, block, quantity\)/);
    assert.equal(findingECheck.afterUncheck.jsonVal, '', 'Auto-filled verify JSON must clear on disclosure change (Finding E)');
    assert.equal(findingECheck.afterUncheck.rootVal, '', 'Auto-filled expected root must clear on disclosure change (Finding E)');
    assert.equal(findingECheck.afterUncheck.hasVerifyBox, false, 'Auto-filled Verified banner must clear on disclosure change (Finding E)');
    assert.equal(findingECheck.afterManualToggle.jsonPreserved, true, 'Manually pasted JSON must persist across disclosure toggles (Finding E)');
    assert.equal(findingECheck.afterManualToggle.rootPreserved, true, 'Manually pasted root must persist across disclosure toggles (Finding E)');
    assert.equal(findingECheck.afterManualToggle.verifyPreserved, true, 'Manual verification banner must persist across disclosure toggles (Finding E)');

    // 8d. Finding C: Delayed live refresh + Compare 100 + Reset must abort refresh, lower refreshBusy, and keep replay
    const findingCCheck = await cdp.eval(`(async () => {
      document.getElementById('btn-clear-header').click();
      await new Promise((r) => setTimeout(r, 100));

      const origFetch = window.fetch.bind(window);
      let releaseFirst = null;
      let firstAborted = false;
      let fetchCalls = 0;
      window.fetch = (input, init) => {
        fetchCalls += 1;
        if (fetchCalls === 1) {
          return new Promise((resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              firstAborted = true;
              reject(new DOMException('Aborted', 'AbortError'));
            }, { once: true });
            releaseFirst = () => resolve(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x38' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }));
          });
        }
        return origFetch(input, init);
      };

      try {
        document.getElementById('drawer-refresh').open = true;
        document.getElementById('btn-fetch-live').click();
        await new Promise((r) => setTimeout(r, 50));
        const busyDuringRefresh = document.getElementById('btn-fetch-live').disabled;

        document.getElementById('btn-primary-compare').click(); // -> 100
        await new Promise((r) => setTimeout(r, 40));
        document.getElementById('btn-reset').click(); // -> Reset cancels refresh
        await new Promise((r) => setTimeout(r, 40));
        const busyAfterReset = document.getElementById('btn-fetch-live').disabled;

        if (releaseFirst) releaseFirst();
        await new Promise((r) => setTimeout(r, 200));

        return {
          busyDuringRefresh,
          busyAfterReset,
          firstAborted,
          fetchCalls,
          verdict: document.getElementById('receipt-verdict-heading')?.textContent?.trim(),
          header: document.getElementById('header-context')?.textContent?.trim(),
          refreshStatusBlocks: document.querySelectorAll('#drawer-refresh .status-block').length,
        };
      } finally {
        window.fetch = origFetch;
      }
    })()`);
    assert.equal(findingCCheck.busyDuringRefresh, true);
    assert.equal(findingCCheck.busyAfterReset, false, 'Reset must clear refreshBusy immediately (Finding C)');
    assert.equal(findingCCheck.firstAborted, true, 'Reset must abort in-flight refresh fetch (Finding C)');
    assert.equal(findingCCheck.fetchCalls, 1, 'Zero follow-up RPC calls allowed after Reset aborts refresh (Finding C)');
    assert.equal(findingCCheck.verdict, 'Short 0.0254 USDT', 'Late refresh must not overwrite Reset replay verdict (Finding C)');
    assert.match(findingCCheck.header, /Dec 18 replay/, 'Late refresh must keep Dec 18 replay header (Finding C)');
    assert.equal(findingCCheck.refreshStatusBlocks, 0, 'Reset must keep refresh status empty (Finding C)');

    // 9. Finding A + T58: 100 -> Oct 16 (id 3995) -> Reviewer slip -> all 10 fields -> mid-proof Clear + BFCache pageshow(persisted=true)
    await cdp.eval(`(() => {
      document.getElementById('btn-primary-compare').click(); // -> 100
      const dateSel = document.getElementById('select-reference-date');
      const octOpt = [...dateSel.options].find((o) => o.textContent.includes('Oct 16'));
      if (octOpt) {
        dateSel.value = octOpt.value;
        dateSel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      document.getElementById('btn-toggle-slip').click(); // open slip
      document.getElementById('drawer-reviewer').open = true;
      for (const k of ['route', 'block', 'reference', 'quantity', 'fee', 'buffer', 'delta', 'assumptions', 'extraGas', 'exitRate']) {
        const chk = document.getElementById('chk-disclose-' + k);
        if (chk && !chk.checked) {
          chk.checked = true;
          chk.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      document.getElementById('drawer-proof').open = true;
      document.getElementById('btn-generate-proof').click();
    })()`);
    await new Promise((r) => setTimeout(r, 150));
    await cdp.eval(`document.getElementById('btn-clear-header').click()`);
    await new Promise((r) => setTimeout(r, 250));

    const postClearSlip = await cdp.eval(`(() => {
      const slip = document.querySelector('.reviewer-slip-band');
      const hiddenPanelsText = [...document.querySelectorAll('[hidden]')].map((n) => n.textContent || '').join(' ');
      return {
        slipHidden: slip?.hidden === true,
        slipChildCount: slip ? slip.childElementCount : -1,
        slipTextLen: (slip?.textContent || '').length,
        has3995InSlipOrHidden: (slip?.textContent || '').includes('3995') || hiddenPanelsText.includes('3995'),
        has100AtomicInDom: document.body.textContent.includes('100000000000000000000'),
      };
    })()`);
    assert.equal(postClearSlip.slipHidden, true);
    assert.equal(postClearSlip.slipChildCount, 0, '.reviewer-slip-band must have childElementCount === 0 after Clear (Finding A)');
    assert.equal(postClearSlip.slipTextLen, 0, '.reviewer-slip-band must have 0 chars after Clear (Finding A)');
    assert.equal(postClearSlip.has3995InSlipOrHidden, false, 'Zero residual id 3995 in hidden panels after Clear (Finding A)');
    assert.equal(postClearSlip.has100AtomicInDom, false, 'Zero residual 100 ppUSDT atomic value in DOM after Clear (Finding A)');

    // Re-open slip with 10 fields, close via toggle -> childElementCount === 0, then reopen and dispatch BFCache pagehide/pageshow(persisted=true)
    await cdp.eval(`(() => {
      document.getElementById('btn-primary-compare').click();
      document.getElementById('btn-toggle-slip').click();
      document.getElementById('drawer-reviewer').open = true;
      const qty = document.getElementById('chk-disclose-quantity');
      qty.checked = true;
      qty.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('btn-toggle-slip').click(); // close slip
    })()`);
    await new Promise((r) => setTimeout(r, 80));
    const afterCloseSlip = await cdp.eval(`(() => ({
      childCount: document.querySelector('.reviewer-slip-band')?.childElementCount ?? -1,
      textLen: (document.querySelector('.reviewer-slip-band')?.textContent || '').length,
    }))()`);
    assert.equal(afterCloseSlip.childCount, 0, 'Closing Reviewer slip must empty .reviewer-slip-band children (Finding A)');
    assert.equal(afterCloseSlip.textLen, 0, 'Closing Reviewer slip must leave 0 residual text (Finding A)');

    await cdp.eval(`(() => {
      document.getElementById('btn-toggle-slip').click(); // reopen slip with quantity
    })()`);
    await new Promise((r) => setTimeout(r, 80));
    await cdp.eval(`window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))`);
    await cdp.eval(`window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`);
    await new Promise((r) => setTimeout(r, 200));

    const wipedState = await cdp.eval(`(() => ({
      verdict: document.getElementById('receipt-verdict-heading')?.textContent?.trim(),
      slipChildCount: document.querySelector('.reviewer-slip-band')?.childElementCount ?? -1,
      slipTextLen: (document.querySelector('.reviewer-slip-band')?.textContent || '').length,
      proofEl: Boolean(document.getElementById('proof-results-list')),
      verifierEl: Boolean(document.getElementById('verifier-result-box')),
      stealthEl: Boolean(document.getElementById('stealth-results-list')),
      jsonArea: document.getElementById('textarea-reviewer-json')?.value || '',
      expectedRoot: document.getElementById('input-expected-root')?.value || '',
      storageCount: localStorage.length + sessionStorage.length,
      cookies: document.cookie,
      announcer: document.getElementById('sr-announcer')?.textContent || '',
    }))()`);
    assert.equal(wipedState.verdict, 'Short 0.0254 USDT', 'Clear must restore replay default');
    assert.equal(wipedState.slipChildCount, 0, 'BFCache pageshow(persisted) must leave .reviewer-slip-band.childElementCount === 0 (Finding A)');
    assert.equal(wipedState.slipTextLen, 0, 'BFCache pageshow(persisted) must leave 0 slip text (Finding A)');
    assert.equal(wipedState.proofEl, false, 'Proof DOM must be wiped');
    assert.equal(wipedState.verifierEl, false, 'Verifier DOM must be wiped');
    assert.equal(wipedState.stealthEl, false, 'Stealth DOM must be wiped');
    assert.equal(wipedState.jsonArea, '', 'Textarea must be wiped');
    assert.equal(wipedState.expectedRoot, '', 'Expected root input must be wiped');
    assert.equal(wipedState.storageCount, 0);
    assert.equal(wipedState.cookies, '');

    assert.equal(cspViolations.length, 0, `CSP violations found: ${cspViolations.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Page errors found: ${pageErrors.join('; ')}`);
    assert.equal(consoleErrors.length, 0, `Console errors found: ${consoleErrors.join('; ')}`);

    console.log('CHROME CDP E2E PASSED: 4 viewports, real Worker Groth16 + live verifier true/false, stealth rotation, reviewer copy + offline verifier, mid-proof Clear + BFCache wipe, 0 CSP/console/page errors.');
  } finally {
    if (chrome.exitCode === null && !chrome.signalCode) {
      const stopped = new Promise(resolve => chrome.once('exit', resolve));
      const fallback = setTimeout(() => chrome.kill('SIGKILL'), 5000);
      if (browser) void browser.send('Browser.close').catch(() => {});
      else chrome.kill('SIGKILL');
      await stopped;
      clearTimeout(fallback);
    }
    browser?.ws.close();
    server.close();
    assert.equal(dirname(resolve(userDataDir)), resolve(tmpdir()));
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    assert.equal(existsSync(userDataDir), false);
  }
}

main().catch((err) => {
  console.error('CHROME CDP E2E FAILED:', err);
  process.exit(1);
});
