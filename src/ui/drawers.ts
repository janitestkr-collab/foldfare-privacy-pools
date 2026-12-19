import type { Overrides } from '../domain/planner.ts';
import type { ComparisonResult } from '../domain/comparison.ts';
import {
  ENDPOINTS,
  type PublicDataSnapshot,
  type RateObservation,
} from '../domain/constants.ts';
import { formatAaveRayApr, formatExactUnits } from '../domain/decimal.ts';
import type { SnapshotPresentation } from '../domain/guards.ts';
import {
  buildReviewerSlipPreview,
  describeInferenceRisks, profitNotice, DISCLOSABLE_FIELD_ORDER,
  normalizeSelectedDisclosures,
  type DisclosableFieldKey,
  type ReviewerAllFields,
  type ReviewerCopyPayload,
  type ReviewerVerificationResult,
} from '../domain/reviewer-copy.ts';
import type { SampleDepositProofOutput } from '../services/deposit-proof.ts';
import type { StealthPreviewState } from '../services/stealth-preview.ts';
import type { PlanCheck } from '../services/plan-verifier.ts';

export interface DrawersState {
  readonly openDrawers: Record<'refresh' | 'proof' | 'stealth' | 'reviewer', boolean>;
  readonly snapshot: PublicDataSnapshot;
  readonly presentation: SnapshotPresentation;
  readonly shareAmount: string;
  readonly observation: RateObservation;
  readonly comparison: ComparisonResult;
  readonly reviewerFields: ReviewerAllFields | null;
  readonly refreshBusy: boolean;
  readonly refreshStatus: string | null;
  readonly refreshError: string | null;
  readonly refreshWarnings: readonly string[];

  readonly proofBusy: boolean;
  readonly proofStage: string | null;
  readonly proofError: string | null;
  readonly proofOutput: SampleDepositProofOutput | null;
  readonly proofMatchesCurrent: boolean;
  readonly verifierBusy: boolean;
  readonly verifierResult: PlanCheck | null;
  readonly verifierMatchesCurrent: boolean;
  readonly verifierError: string | null;
  readonly displayedVerifierAddress: `0x${string}`;
  readonly displayedVerifierSourceNote: string;

  readonly stealthState: StealthPreviewState | null;

  readonly selectedDisclosures: readonly DisclosableFieldKey[];
  readonly reviewerPayload: ReviewerCopyPayload | null;
  readonly reviewerStatus: string | null;
  readonly verifyInputJson: string;
  readonly verifyExpectedRoot: string;
  readonly verifyResult: ReviewerVerificationResult | null;
}

export interface DrawersHandlers {
  readonly onDrawerToggle: (key: 'refresh' | 'proof' | 'stealth' | 'reviewer', open: boolean) => void;
  readonly onRefreshLive: () => void;
  readonly onGenerateProof: () => void;
  readonly onCheckProofOnChain: () => void;
  readonly onGenerateStealth: () => void;
  readonly onToggleDisclosureField: (field: DisclosableFieldKey, checked: boolean) => void;
  readonly onBuildAndSaveReviewerCopy: () => void;
  readonly onCopyReviewerJson: () => void;
  readonly onVerifyInputChange: (jsonText: string, expectedRoot: string) => void;
  readonly onRunOfflineVerifier: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function chevronSvg(): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'summary-chevron');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M3.5 5.75L8 10.25L12.5 5.75');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

function buildDrawer(
  id: string,
  title: string,
  hint: string,
  open: boolean,
  onToggle: (isOpen: boolean) => void
): { details: HTMLDetailsElement; body: HTMLDivElement } {
  const details = el('details', 'tool-drawer');
  details.id = id;
  details.open = open;

  const summary = el('summary', 'tool-summary');
  summary.appendChild(chevronSvg());
  summary.appendChild(el('span', undefined, title));
  summary.appendChild(el('span', 'summary-hint', hint));
  details.appendChild(summary);

  const body = el('div', 'drawer-body');
  details.appendChild(body);

  details.addEventListener('toggle', () => {
    onToggle(details.open);
  });

  return { details, body };
}

function appendKv(dl: HTMLDListElement, label: string, value: string, mono = false): void {
  dl.appendChild(el('dt', undefined, label));
  dl.appendChild(el('dd', mono ? 'code-value' : undefined, value));
}

export function renderDrawers(
  mount: HTMLElement,
  state: DrawersState,
  handlers: DrawersHandlers
): void {
  mount.replaceChildren();

  // 1. Refresh Public Data Drawer
  {
    const { details, body } = buildDrawer(
      'drawer-refresh',
      'Refresh public data',
      state.presentation.drawerHint,
      state.openDrawers.refresh,
      (open) => handlers.onDrawerToggle('refresh', open)
    );

    const originText =
      typeof window !== 'undefined' ? window.location.origin : 'local origin';
    body.appendChild(
      el(
        'p',
        'drawer-copy',
        `Disclosure before network call: refreshing connects directly from ${originText} with credentials omitted and no referrer. Both 10 and 100 ppUSDT quotes are fetched together so your active share choice is not isolated.`
      )
    );

    const list = el('ul', 'drawer-list');
    list.appendChild(
      el(
        'li',
        undefined,
        `BNB Chain RPC: ${ENDPOINTS.rpc} (pinned block hash checked before and after reads, dynamic PoolVault.depositVerifier())`
      )
    );
    list.appendChild(
      el(
        'li',
        undefined,
        `ASP public API: ${ENDPOINTS.asp} (public key, entrypoints, association-set root, ppUSDT rate history first page)`
      )
    );
    list.appendChild(
      el(
        'li',
        undefined,
        `Relayer public API: ${ENDPOINTS.relayer} (/v1/details/evm/56 and uncommitted commit=false swap quotes for 10 & 100 ppUSDT)`
      )
    );
    body.appendChild(list);

    const actions = el('div', 'drawer-actions');
    const fetchBtn = el(
      'button',
      'action-btn',
      state.refreshBusy ? 'Fetching public data…' : 'Fetch live public data'
    );
    fetchBtn.id = 'btn-fetch-live';
    fetchBtn.type = 'button';
    fetchBtn.disabled = state.refreshBusy;
    fetchBtn.addEventListener('click', handlers.onRefreshLive);
    actions.appendChild(fetchBtn);
    body.appendChild(actions);

    if (state.refreshError) {
      body.appendChild(el('div', 'status-block is-error', state.refreshError));
    } else if (state.refreshStatus) {
      body.appendChild(el('div', 'status-block', state.refreshStatus));
    }

    if (state.presentation.verdictHeldReason) {
      body.appendChild(el('div', 'status-block is-error', state.presentation.verdictHeldReason));
    }
    for (const warning of state.refreshWarnings) {
      body.appendChild(el('div', 'status-block is-error', warning));
    }

    const dl = el('dl', 'kv-list');
    appendKv(dl, 'Data mode', state.presentation.dataModeLabel);
    appendKv(
      dl,
      'Pinned block',
      `${state.snapshot.blockNumber.toString()} (${state.snapshot.blockTimestamp})`
    );
    appendKv(dl, 'Block hash', state.snapshot.blockHash, true);
    appendKv(dl, 'PoolVault.depositVerifier()', state.displayedVerifierAddress, true);
    appendKv(dl, 'Verifier source', state.displayedVerifierSourceNote);
    appendKv(
      dl,
      'ASP root sync',
      state.snapshot.aspRootsMatch
        ? 'Registry matches ASP (No membership claim)'
        : 'Mismatch (live verdict & export held)'
    );
    appendKv(
      dl,
      'Route checks',
      `ppUSDT enabled=${String(state.snapshot.ppUsdtEnabled)}, approvedZaps=${String(state.snapshot.zapApproved)}, swapsSupported=${String(state.snapshot.swapsSupported)}, routerInProcessors=${String(state.snapshot.routerInProcessors)}`
    );
    appendKv(
      dl,
      'Entrypoint maxRelayFee',
      state.snapshot.maxRelayFeeShares === 0n
        ? '0 (unlimited)'
        : `${formatExactUnits(state.snapshot.maxRelayFeeShares, 18)} ppUSDT`
    );
    appendKv(
      dl,
      'Public entry quotes · 10 / 100',
      [state.snapshot.quotes[10], state.snapshot.quotes[100]].map(q => formatExactUnits(q.quoteUnderlyingNeeded) + ' USDT').join(' / ')
    );
    if (state.snapshot.aaveSupplyRateRay !== null) {
      const apr = formatAaveRayApr(state.snapshot.aaveSupplyRateRay);
      appendKv(dl, apr.label, `${apr.percentDisplay} (exact ${apr.percentExact})`);
    }
    if (state.snapshot.rateHistoryPageOnly) {
      appendKv(
        dl,
        'Rate history window',
        `First page observations only (up to id ${state.snapshot.lastSyncedRateId}); not labeled as latest`
      );
    }
    body.appendChild(dl);
    mount.appendChild(details);
  }

  // 2. Verify Sample Deposit Proof Drawer
  {
    const activeProof = state.proofMatchesCurrent ? state.proofOutput : null;
    const activeVerifier =
      state.proofMatchesCurrent && state.verifierMatchesCurrent ? state.verifierResult : null;

    const hint = activeVerifier
      ? activeVerifier.validProofAccepted && !activeVerifier.tamperedValueAccepted && activeVerifier.localAccepted && !activeVerifier.localTamperedAccepted
        ? 'Local replay + public control passed'
        : 'Check failed'
      : activeProof?.localVerified
        ? `Local verified (${activeProof.durationMs} ms)`
        : 'Same-origin Worker';

    const { details, body } = buildDrawer(
      'drawer-proof',
      'Check this amount · sample deposit',
      hint,
      state.openDrawers.proof,
      (open) => handlers.onDrawerToggle('proof', open)
    );

    body.appendChild(
      el(
        'p',
        'drawer-copy',
        `Generate a local SDK deposit proof for a fresh ${state.shareAmount} ppUSDT example note. The +1 test changes one atomic unit. Your exit remains an unsigned estimate. This checks neither ownership nor withdrawal eligibility.`
      )
    );

    const actions = el('div', 'drawer-actions');
    const proveBtn = el(
      'button',
      'action-btn',
      state.proofBusy
        ? 'Generating Groth16 proof…'
        : state.verifierBusy
          ? 'Locked while verifying…'
          : 'Generate & verify sample proof'
    );
    proveBtn.id = 'btn-generate-proof';
    proveBtn.type = 'button';
    // Finding 02: lock regenerate while verifying on-chain as well as while proving
    proveBtn.disabled = state.proofBusy || state.verifierBusy;
    proveBtn.addEventListener('click', handlers.onGenerateProof);
    actions.appendChild(proveBtn);

    if (activeProof && activeProof.localVerified) {
      const checkChainBtn = el(
        'button',
        'secondary-btn',
        state.verifierBusy ? 'Checking verifier…' : 'Read BNB verifier & replay locally'
      );
      checkChainBtn.id = 'btn-check-verifier';
      checkChainBtn.type = 'button';
      checkChainBtn.disabled = state.verifierBusy || state.proofBusy;
      checkChainBtn.addEventListener('click', handlers.onCheckProofOnChain);
      actions.appendChild(checkChainBtn);
    }
    body.appendChild(actions);

    if (state.proofStage && state.proofBusy) {
      body.appendChild(el('div', 'status-block', state.proofStage));
    }
    if (state.proofError) {
      body.appendChild(el('div', 'status-block is-error', state.proofError));
    }

    if (activeProof) {
      const out = activeProof;
      const dl = el('dl', 'kv-list');
      dl.id = 'proof-results-list';
      appendKv(dl, 'Circuit SHA-256', 'deposit.wasm, groth16_pkey.zkey, groth16_vkey.json verified');
      appendKv(dl, 'Local verifyDeposit', out.localVerified ? 'true (accepted)' : 'false');
      appendKv(
        dl,
        'Local value + 1 control',
        !out.tamperedLocalVerified ? 'false (tamper rejected)' : 'unexpected true'
      );
      appendKv(
        dl,
        'G2 order check',
        out.doubleFlippedG2Rejected ? 'Double-flipped G2 rejected' : 'unexpected pass'
      );
      appendKv(dl, 'Proving time', `${out.durationMs} ms (single-thread Worker)`);
      appendKv(dl, 'Public tokenId', out.tokenId, true);
      appendKv(dl, 'Public value (atomic)', out.valueAtomic, true);
      appendKv(dl, 'Public commitment', out.commitment, true);
      appendKv(dl, 'Public context', out.context, true);
      body.appendChild(dl);

      // Finding 12: distinguish observed verifier address/block from live pinned verification block
      body.appendChild(
        el(
          'p',
          'drawer-copy',
          `Optional network check via ${ENDPOINTS.rpc}. The RPC sees your IP and a separate fixed 10-share test, never your proof. We read PoolVault.depositVerifier() and its bytecode at one block, then run your amount against that code locally.`
        )
      );

      if (state.verifierError) {
        body.appendChild(el('div', 'status-block is-error', state.verifierError));
      }
      if (activeVerifier) {
        const vr = activeVerifier;
        const vBlock = el(
          'div',
          vr.validProofAccepted && !vr.tamperedValueAccepted && vr.localAccepted && !vr.localTamperedAccepted
            ? 'status-block'
            : 'status-block is-error'
        );
        vBlock.id = 'verifier-result-box';
        const changedNote = vr.verifierAddressChanged
          ? ' Verifier address updated from snapshot observation.'
          : '';
        vBlock.textContent = `Local EVM · ${state.shareAmount} ppUSDT = ${vr.localAccepted}, +1 = ${vr.localTamperedAccepted}. BNB read-only · fixed 10-share control (${vr.verifierAddress}, pinned block ${vr.blockNumber} / ${vr.blockTag}): original proof = ${vr.validProofAccepted}; value + 1 = ${vr.tamperedValueAccepted}.${changedNote} No transaction broadcast.`;
        body.appendChild(vBlock);
      }

      // Finding 08: unsignedYieldSummary is only rendered if real wallet-free prepareYieldDeposit succeeds
      if (out.unsignedYieldSummary) {
        const u = out.unsignedYieldSummary;
        body.appendChild(el('hr', 'sub-divider'));
        body.appendChild(el('h3', 'sub-heading', 'Unsigned yield deposit summary (wallet-free)'));
        const udl = el('dl', 'kv-list');
        appendKv(udl, 'Target router', u.router, true);
        appendKv(udl, 'Function', `${u.functionName} (round-trip re-decoded)`);
        appendKv(udl, 'Shares (atomic)', u.sharesAtomic, true);
        appendKv(udl, 'maxUnderlyingIn (atomic)', u.maxUnderlyingInAtomic, true);
        body.appendChild(udl);
        body.appendChild(el('p', 'drawer-copy', u.warning));
      }
    }

    mount.appendChild(details);
  }

  // 3. Stealth Receive Preview Drawer
  {
    const { details, body } = buildDrawer(
      'drawer-stealth',
      'Stealth receive preview',
      state.stealthState ? 'Ephemeral derived' : 'SCHEME_CANONICAL',
      state.openDrawers.stealth,
      (open) => handlers.onDrawerToggle('stealth', open)
    );

    body.appendChild(
      el(
        'p',
        'drawer-copy',
        'Derives a one-time receive address locally using @0xbow/privacy-pools-v2-sdk/stealth (SCHEME_CANONICAL) from a fresh ephemeral key pair so public recipient addresses are not reused.'
      )
    );

    const actions = el('div', 'drawer-actions');
    const stealthBtn = el(
      'button',
      'action-btn',
      state.stealthState ? 'Rotate ephemeral key' : 'Generate stealth preview'
    );
    stealthBtn.id = 'btn-stealth-preview';
    stealthBtn.type = 'button';
    stealthBtn.addEventListener('click', handlers.onGenerateStealth);
    actions.appendChild(stealthBtn);
    body.appendChild(actions);

    if (state.stealthState) {
      const dl = el('dl', 'kv-list');
      dl.id = 'stealth-results-list';
      appendKv(dl, 'Scheme', `SCHEME_CANONICAL (${state.stealthState.schemeId})`);
      appendKv(dl, 'One-time stealth address', state.stealthState.stealthAddress, true);
      appendKv(dl, 'Ephemeral public key', state.stealthState.ephemeralPubKey, true);
      appendKv(dl, 'View tag', state.stealthState.viewTagHex, true);
      body.appendChild(dl);
      body.appendChild(el('p', 'drawer-copy', state.stealthState.boundaryNote));
    }

    mount.appendChild(details);
  }

  // 4. Reviewer Copy & Offline Verifier Drawer
  {
    const normalizedSelected = normalizeSelectedDisclosures(state.selectedDisclosures);
    const { details, body } = buildDrawer(
      'drawer-reviewer',
      'Reviewer copy & offline verifier',
      `${normalizedSelected.length} of ${DISCLOSABLE_FIELD_ORDER.length} fields`,
      state.openDrawers.reviewer,
      (open) => handlers.onDrawerToggle('reviewer', open)
    );

    body.appendChild(
      el(
        'p',
        'drawer-copy',
        'Select which fields to reveal in a salted SHA-256 16-leaf Merkle reviewer copy. Defaults to route and block only. Groth16 proof bytes are always excluded because their public signals expose share quantity.'
      )
    );

    const fieldsMeta: readonly { key: DisclosableFieldKey; label: string }[] = [
      { key: 'route', label: 'Route (chain & asset path)' },
      { key: 'block', label: 'Block number & hash' },
      { key: 'reference', label: 'Reference observation ID' },
      { key: 'quantity', label: 'Share quantity' },
      { key: 'fee', label: 'Relay fee estimate' },
      { key: 'buffer', label: '30 bp swap buffer' },
      { key: 'delta', label: 'Pre-swap USDT delta' },
      { key: 'assumptions', label: 'Calculation assumptions (incl. actual cost)' },
      { key: 'extraGas', label: 'Extra gas · USDT' },
      { key: 'exitRate', label: 'Exit rate · USDT/ppUSDT' },
    ];

    const grid = el('div', 'checkbox-grid');
    for (const f of fieldsMeta) {
      const label = el('label', 'checkbox-item');
      const input = el('input');
      input.type = 'checkbox';
      input.id = `chk-disclose-${f.key}`;
      input.checked = normalizedSelected.includes(f.key);
      input.addEventListener('change', () => {
        handlers.onToggleDisclosureField(f.key, input.checked);
      });
      label.appendChild(input);
      label.appendChild(el('span', undefined, f.label));
      grid.appendChild(label);
    }
    body.appendChild(grid);

    // Pre-save preview of exact values to be disclosed (Findings 04 & B)
    if (state.reviewerFields && normalizedSelected.length > 0 && state.presentation.canSaveReviewerCopy) {
      const preview = buildReviewerSlipPreview({
        selected: normalizedSelected,
        fields: state.reviewerFields,
        blockNumber: state.snapshot.blockNumber,
      });
      const previewDl = el('dl', 'kv-list');
      previewDl.id = 'reviewer-presave-preview';
      for (const line of preview.lines) {
        appendKv(previewDl, `Will disclose (${line.label})`, line.presaveValue, line.key !== 'route');
      }
      body.appendChild(previewDl);
    }

    const risks = describeInferenceRisks(normalizedSelected);
    const riskBlock = el('div', 'status-block');
    riskBlock.id = 'reviewer-risk-block';
    riskBlock.textContent = risks.join(' ') + ' ' + profitNotice(normalizedSelected);
    body.appendChild(riskBlock);

    if (state.presentation.verdictHeldReason) {
      body.appendChild(
        el(
          'div',
          'status-block is-error',
          `Export locked: ${state.presentation.verdictHeldReason}`
        )
      );
    }

    body.appendChild(
      el(
        'p',
        'drawer-copy',
        'Boundary before export: Clear wipes browser memory, workers, and object URLs, but cannot physically erase files already saved to disk, data already written to the system clipboard, or requests already sent over RPC.'
      )
    );

    const actions = el('div', 'drawer-actions');
    const saveBtn = el('button', 'action-btn', 'Save reviewer copy');
    saveBtn.id = 'btn-save-reviewer-copy';
    saveBtn.type = 'button';
    saveBtn.disabled =
      normalizedSelected.length === 0 ||
      !state.comparison.ok ||
      !state.presentation.canSaveReviewerCopy;
    saveBtn.addEventListener('click', handlers.onBuildAndSaveReviewerCopy);
    actions.appendChild(saveBtn);

    const copyBtn = el('button', 'secondary-btn', 'Copy JSON');
    copyBtn.id = 'btn-copy-reviewer-json';
    copyBtn.type = 'button';
    copyBtn.disabled = !state.reviewerPayload;
    copyBtn.addEventListener('click', handlers.onCopyReviewerJson);
    actions.appendChild(copyBtn);
    body.appendChild(actions);

    if (state.reviewerStatus) {
      const statusBox = el('div', 'status-block', state.reviewerStatus);
      statusBox.id = 'reviewer-status-box';
      body.appendChild(statusBox);
    }

    if (state.reviewerPayload) {
      const dl = el('dl', 'kv-list');
      dl.id = 'reviewer-saved-summary';
      appendKv(dl, 'Merkle root', state.reviewerPayload.root, true);
      appendKv(
        dl,
        'Disclosed fields',
        state.reviewerPayload.disclosedFields.map((f) => f.key).join(', ')
      );
      appendKv(
        dl,
        'Omitted fields',
        `${state.reviewerPayload.omittedFieldCount} excluded (0 salts exported)`
      );
      body.appendChild(dl);
    }

    body.appendChild(el('hr', 'sub-divider'));
    body.appendChild(el('h3', 'sub-heading', 'Offline reviewer verifier'));

    const rootLabel = el('label', 'field-label', 'Expected shared Merkle root (optional)');
    rootLabel.htmlFor = 'input-expected-root';
    body.appendChild(rootLabel);
    const rootInput = el('input', 'text-input');
    rootInput.id = 'input-expected-root';
    rootInput.type = 'text';
    rootInput.autocomplete = 'off';
    rootInput.value = state.verifyExpectedRoot;
    rootInput.placeholder = '0x... (optional shared root)';
    rootInput.addEventListener('input', () => {
      handlers.onVerifyInputChange(jsonArea.value, rootInput.value);
    });
    body.appendChild(rootInput);

    const jsonLabel = el('label', 'field-label', 'Reviewer copy JSON');
    jsonLabel.htmlFor = 'textarea-reviewer-json';
    body.appendChild(jsonLabel);
    const jsonArea = el('textarea', 'json-textarea');
    jsonArea.id = 'textarea-reviewer-json';
    jsonArea.autocomplete = 'off';
    jsonArea.value = state.verifyInputJson;
    jsonArea.placeholder = 'Paste reviewer copy JSON to verify Merkle paths offline';
    jsonArea.addEventListener('input', () => {
      handlers.onVerifyInputChange(jsonArea.value, rootInput.value);
    });
    body.appendChild(jsonArea);

    const verifyActions = el('div', 'drawer-actions');
    const verifyBtn = el('button', 'secondary-btn', 'Verify JSON offline');
    verifyBtn.id = 'btn-verify-reviewer-json';
    verifyBtn.type = 'button';
    verifyBtn.addEventListener('click', handlers.onRunOfflineVerifier);
    verifyActions.appendChild(verifyBtn);
    body.appendChild(verifyActions);

    if (state.verifyResult) {
      const vr = state.verifyResult;
      const box = el('div', vr.valid ? 'status-block' : 'status-block is-error');
      box.id = 'reviewer-verify-result';
      box.textContent = vr.valid
        ? `Verified offline (${vr.verifiedKeys.join(', ')}) against root ${vr.root}. ${profitNotice(vr.verifiedKeys)} Guarantees consistency with this root only; not an issuer signature or ASP approval.`
        : `Verification failed: ${vr.errors.join(' ')}`;
      body.appendChild(box);
    }

    mount.appendChild(details);
  }
}

export function buildReviewerFieldsFromState(params: {
  readonly gasUsdt: bigint;
  readonly overrides: Overrides;
  readonly snapshot: PublicDataSnapshot;
  readonly observation: RateObservation;
  readonly comparison: ComparisonResult;
}): ReviewerAllFields {
  if (!params.comparison.ok) {
    throw new Error('Cannot build reviewer copy without a valid comparison.');
  }
  return {
    route: 'BNB Chain (56) · ppUSDT to BNB (local pre-swap USDT estimate)',
    block: `${params.snapshot.blockNumber.toString()} · ${params.snapshot.blockHash}`,
    reference: `${params.observation.id === -2 ? 'interpolated' : params.observation.id === -1 ? 'block' : 'id=' + params.observation.id} · ${params.observation.timestamp} · rate=${params.observation.exchangeRate.toString()}`,
    quantity: params.comparison.quantityShares.toString(),
    fee: params.comparison.relayFeeShares.toString(),
    buffer: params.comparison.bufferShares.toString(),
    delta: params.comparison.deltaUsdt.toString(),
    extraGas: params.gasUsdt.toString(),
    exitRate: params.snapshot.currentExchangeRate.toString(),
    assumptions: '18 decimals. Profit = floor((quantity × 0.997 − fee) × exitRate − extraGas − entry) in atomic USDT, using token units before rounding. ' +
      (params.overrides.entryCostUsdt === undefined ? 'Entry = quantity × reference rate.' :
        'Entry = ' + formatExactUnits(params.overrides.entryCostUsdt) + ' USDT total.') +
      (params.overrides.relayFeeShares === undefined ? ' Higher public fee.' : ' Custom fee.'),
  };
}
