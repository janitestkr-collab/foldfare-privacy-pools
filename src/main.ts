import './polyfills.ts';
import { evaluateSnapshotComparison } from './domain/comparison.ts';
import {
  ENDPOINTS,
  REPLAY_SNAPSHOT,
  type PublicDataSnapshot,
  type StandardShareAmount,
} from './domain/constants.ts';
import { isQuoteFresh } from './domain/guards.ts';
import { SessionLifecycle } from './domain/lifecycle.ts';
import {
  DEFAULT_DISCLOSED_FIELDS,
  createReviewerCopy,
  verifyReviewerCopy,
  type DisclosableFieldKey,
  type ReviewerCopyPayload,
  type ReviewerVerificationResult,
} from './domain/reviewer-copy.ts';
import type { SampleDepositProofOutput } from './services/deposit-proof.ts';
import { fetchLivePublicSnapshot } from './services/public-data.ts';
import {
  deriveStealthReceivePreview,
  type StealthPreviewState,
} from './services/stealth-preview.ts';
import {
  checkDepositProofOnChain,
  deserializeChainProof,
  type OnChainVerifierCheckResult,
} from './services/verifier-rpc.ts';
import {
  buildReviewerFieldsFromState,
  renderDrawers,
  type DrawersState,
} from './ui/drawers.ts';
import { renderReceipt } from './ui/receipt.ts';
import type {
  ProverWorkerRequest,
  ProverWorkerResponse,
} from './workers/deposit-prover.worker.ts';

interface UndoEntry {
  readonly shareAmount: StandardShareAmount;
  readonly observationId: number;
  readonly foldOpen: boolean;
  readonly slipOpen: boolean;
}

interface AppState {
  snapshot: PublicDataSnapshot;
  shareAmount: StandardShareAmount;
  observationId: number;
  foldOpen: boolean;
  slipOpen: boolean;
  lastUndo: UndoEntry | null;
  openDrawers: Record<'refresh' | 'proof' | 'stealth' | 'reviewer', boolean>;
  refreshBusy: boolean;
  refreshStatus: string | null;
  refreshError: string | null;
  refreshWarnings: readonly string[];
  proofBusy: boolean;
  proofStage: string | null;
  proofError: string | null;
  proofOutput: SampleDepositProofOutput | null;
  verifierBusy: boolean;
  verifierResult: OnChainVerifierCheckResult | null;
  verifierError: string | null;
  stealthState: StealthPreviewState | null;
  selectedDisclosures: readonly DisclosableFieldKey[];
  reviewerPayload: ReviewerCopyPayload | null;
  reviewerStatus: string | null;
  verifyInputJson: string;
  verifyExpectedRoot: string;
  verifyResult: ReviewerVerificationResult | null;
}

function createInitialState(): AppState {
  return {
    snapshot: REPLAY_SNAPSHOT,
    shareAmount: 10,
    observationId: REPLAY_SNAPSHOT.observations[0]!.id,
    foldOpen: false,
    slipOpen: false,
    lastUndo: null,
    openDrawers: {
      refresh: false,
      proof: false,
      stealth: false,
      reviewer: false,
    },
    refreshBusy: false,
    refreshStatus: null,
    refreshError: null,
    refreshWarnings: [],
    proofBusy: false,
    proofStage: null,
    proofError: null,
    proofOutput: null,
    verifierBusy: false,
    verifierResult: null,
    verifierError: null,
    stealthState: null,
    selectedDisclosures: [...DEFAULT_DISCLOSED_FIELDS],
    reviewerPayload: null,
    reviewerStatus: null,
    verifyInputJson: '',
    verifyExpectedRoot: '',
    verifyResult: null,
  };
}

let state: AppState = createInitialState();
let activeWorker: Worker | null = null;
let freshnessInterval: ReturnType<typeof setInterval> | null = null;

const receiptMount = document.getElementById('receipt-mount')!;
const drawersMount = document.getElementById('drawers-mount')!;
const headerContextEl = document.getElementById('header-context')!;
const primaryCompareBtn = document.getElementById('btn-primary-compare') as HTMLButtonElement;
const dateSelectEl = document.getElementById('select-reference-date') as HTMLSelectElement;
const undoBtn = document.getElementById('btn-undo') as HTMLButtonElement;
const resetBtn = document.getElementById('btn-reset') as HTMLButtonElement;
const toggleSlipBtn = document.getElementById('btn-toggle-slip') as HTMLButtonElement;
const clearHeaderBtn = document.getElementById('btn-clear-header') as HTMLButtonElement;
const announcerEl = document.getElementById('sr-announcer')!;

function announce(message: string): void {
  announcerEl.textContent = '';
  // Force screen reader re-announcement without stale content
  requestAnimationFrame(() => {
    announcerEl.textContent = message;
  });
}

function terminateWorker(): void {
  if (activeWorker) {
    activeWorker.terminate();
    activeWorker = null;
  }
}

const lifecycle = new SessionLifecycle({
  onTerminateWorker: () => {
    terminateWorker();
  },
  onResetStateAndDom: () => {
    state = createInitialState();
    announcerEl.textContent = '';
    // Clear any residual DOM inputs/selects before re-render
    const inputs = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input, textarea'
    );
    for (const inp of inputs) {
      if (inp instanceof HTMLInputElement && inp.type === 'checkbox') {
        inp.checked = false;
      } else {
        inp.value = '';
      }
    }
    renderAll();
  },
});

function getSelectedObservation() {
  return (
    state.snapshot.observations.find((o) => o.id === state.observationId) ??
    state.snapshot.observations[0]!
  );
}

function isLiveStale(): boolean {
  if (state.snapshot.source !== 'live') return false;
  return !isQuoteFresh(state.snapshot.observedAtMs);
}

function pushUndoSnapshot(): void {
  state.lastUndo = {
    shareAmount: state.shareAmount,
    observationId: state.observationId,
    foldOpen: state.foldOpen,
    slipOpen: state.slipOpen,
  };
}

function isDefaultComparison(): boolean {
  return (
    state.snapshot.source === 'replay' &&
    state.shareAmount === 10 &&
    state.observationId === REPLAY_SNAPSHOT.observations[0]!.id &&
    !state.foldOpen &&
    !state.slipOpen
  );
}

function syncDateSelect(): void {
  dateSelectEl.replaceChildren();
  for (const obs of state.snapshot.observations) {
    const opt = document.createElement('option');
    opt.value = String(obs.id);
    opt.textContent = `${obs.shortDate} (id ${obs.id})`;
    if (obs.id === state.observationId) {
      opt.selected = true;
    }
    dateSelectEl.appendChild(opt);
  }
  dateSelectEl.value = String(getSelectedObservation().id);
}

function renderAll(): void {
  const observation = getSelectedObservation();
  const quote = state.snapshot.quotes[state.shareAmount];
  const stale = isLiveStale();
  const mode =
    state.snapshot.source === 'live' && !stale && state.snapshot.aspRootsMatch
      ? 'live'
      : 'replay';

  const comparison = evaluateSnapshotComparison({
    quote,
    observation,
    mode,
  });

  headerContextEl.textContent =
    state.snapshot.source === 'live' && !stale
      ? `${observation.shortDate} reference · Live block ${state.snapshot.blockNumber.toString()}`
      : `${observation.shortDate} reference · Dec 18 replay`;

  primaryCompareBtn.textContent =
    state.shareAmount === 10 ? 'Compare 100 shares' : 'Compare 10 shares';

  syncDateSelect();
  undoBtn.disabled = state.lastUndo === null;
  resetBtn.disabled = isDefaultComparison();
  toggleSlipBtn.setAttribute('aria-pressed', state.slipOpen ? 'true' : 'false');

  renderReceipt(receiptMount, {
    snapshot: state.snapshot,
    shareAmount: state.shareAmount,
    observation,
    comparison,
    foldOpen: state.foldOpen,
    slipOpen: state.slipOpen,
    isStaleLive: stale,
    onToggleFold: () => {
      lifecycle.touchActivity();
      pushUndoSnapshot();
      state.foldOpen = !state.foldOpen;
      renderAll();
      announce(
        state.foldOpen
          ? 'Corner unfolded: 30 bp swap buffer highlighted.'
          : 'Corner folded.'
      );
    },
  });

  const drawersState: DrawersState = {
    openDrawers: state.openDrawers,
    snapshot: state.snapshot,
    shareAmount: state.shareAmount,
    observation,
    comparison,
    isStaleLive: stale,
    refreshBusy: state.refreshBusy,
    refreshStatus: state.refreshStatus,
    refreshError: state.refreshError,
    refreshWarnings: state.refreshWarnings,
    proofBusy: state.proofBusy,
    proofStage: state.proofStage,
    proofError: state.proofError,
    proofOutput: state.proofOutput,
    verifierBusy: state.verifierBusy,
    verifierResult: state.verifierResult,
    verifierError: state.verifierError,
    stealthState: state.stealthState,
    selectedDisclosures: state.selectedDisclosures,
    reviewerPayload: state.reviewerPayload,
    reviewerStatus: state.reviewerStatus,
    verifyInputJson: state.verifyInputJson,
    verifyExpectedRoot: state.verifyExpectedRoot,
    verifyResult: state.verifyResult,
  };

  renderDrawers(drawersMount, drawersState, {
    onDrawerToggle: (key, open) => {
      lifecycle.touchActivity();
      state.openDrawers[key] = open;
    },
    onRefreshLive: () => {
      void handleRefreshLive();
    },
    onGenerateProof: () => {
      handleGenerateProof();
    },
    onCheckProofOnChain: () => {
      void handleCheckProofOnChain();
    },
    onGenerateStealth: () => {
      handleGenerateStealth();
    },
    onToggleDisclosureField: (field, checked) => {
      lifecycle.touchActivity();
      const set = new Set(state.selectedDisclosures);
      if (checked) set.add(field);
      else set.delete(field);
      state.selectedDisclosures = [...set];
      state.reviewerPayload = null;
      state.reviewerStatus = null;
      renderAll();
    },
    onBuildAndSaveReviewerCopy: () => {
      void handleBuildAndSaveReviewerCopy();
    },
    onCopyReviewerJson: () => {
      void handleCopyReviewerJson();
    },
    onVerifyInputChange: (jsonText, expectedRoot) => {
      lifecycle.touchActivity();
      state.verifyInputJson = jsonText;
      state.verifyExpectedRoot = expectedRoot;
    },
    onRunOfflineVerifier: () => {
      void handleRunOfflineVerifier();
    },
  });
}

async function handleRefreshLive(): Promise<void> {
  lifecycle.touchActivity();
  const ticket = lifecycle.beginOperation('refresh');
  state.refreshBusy = true;
  state.refreshError = null;
  state.refreshStatus = 'Reading pinned BSC block, router quotes, ASP root, and relayer quotes…';
  renderAll();

  try {
    const result = await fetchLivePublicSnapshot({ signal: ticket.signal });
    if (!ticket.isCurrent()) return;

    state.snapshot = result.snapshot;
    if (!result.snapshot.observations.some((o) => o.id === state.observationId)) {
      state.observationId = result.snapshot.observations[0]!.id;
    }
    state.refreshWarnings = result.warnings;
    state.refreshStatus = `Fetched live BNB Chain block ${result.snapshot.blockNumber.toString()} (both 10 & 100 ppUSDT quotes, block hash parity verified).`;
    state.refreshError = null;
    announce(`Live public data loaded at block ${result.snapshot.blockNumber.toString()}.`);
  } catch (err) {
    if (!ticket.isCurrent()) return;
    state.refreshError = `Live refresh failed; staying on last verified snapshot. ${
      err instanceof Error ? err.message : String(err)
    }`;
    state.refreshStatus = null;
    announce('Live refresh failed; showing replay snapshot.');
  } finally {
    if (ticket.isCurrent()) {
      state.refreshBusy = false;
      lifecycle.endOperation('refresh', ticket.signal);
      renderAll();
    }
  }
}

function handleGenerateProof(): void {
  lifecycle.touchActivity();
  terminateWorker();

  const ticket = lifecycle.beginOperation('proof');
  state.proofBusy = true;
  state.proofStage = 'Starting same-origin Groth16 Web Worker…';
  state.proofError = null;
  state.proofOutput = null;
  state.verifierResult = null;
  state.verifierError = null;
  renderAll();

  const worker = new Worker(new URL('./workers/deposit-prover.worker.ts', import.meta.url), {
    type: 'module',
  });
  activeWorker = worker;

  worker.addEventListener('message', (event: MessageEvent<ProverWorkerResponse>) => {
    const msg = event.data;
    if (!msg || msg.gen !== ticket.gen || !ticket.isCurrent()) {
      return;
    }
    if (msg.type === 'progress') {
      state.proofStage = msg.stage;
      renderAll();
      return;
    }
    if (msg.type === 'error') {
      state.proofBusy = false;
      state.proofStage = null;
      state.proofError = msg.message;
      lifecycle.endOperation('proof', ticket.signal);
      renderAll();
      announce('Sample deposit proof failed.');
      return;
    }
    if (msg.type === 'result') {
      state.proofBusy = false;
      state.proofStage = null;
      state.proofOutput = msg.output;
      lifecycle.endOperation('proof', ticket.signal);
      renderAll();
      announce(
        `Sample deposit proof verified locally in ${msg.output.durationMs} milliseconds.`
      );
    }
  });

  worker.addEventListener('error', (err) => {
    if (!ticket.isCurrent()) return;
    state.proofBusy = false;
    state.proofStage = null;
    state.proofError = err.message || 'Prover Web Worker encountered an error.';
    lifecycle.endOperation('proof', ticket.signal);
    renderAll();
  });

  const quoteUnderlyingNeeded =
    state.snapshot.quotes[state.shareAmount].quoteUnderlyingNeeded.toString();

  const request: ProverWorkerRequest = {
    type: 'prove',
    gen: ticket.gen,
    baseUrl: window.location.href,
    shareAmount: state.shareAmount,
    mode: 'fresh-ephemeral',
    quoteUnderlyingNeededAtomic: quoteUnderlyingNeeded,
  };
  worker.postMessage(request);
}

async function handleCheckProofOnChain(): Promise<void> {
  if (!state.proofOutput) return;
  lifecycle.touchActivity();
  const ticket = lifecycle.beginOperation('verifier');
  state.verifierBusy = true;
  state.verifierError = null;
  state.verifierResult = null;
  renderAll();

  try {
    const formatted = deserializeChainProof(state.proofOutput.formattedProof);
    const result = await checkDepositProofOnChain({
      rpcUrl: ENDPOINTS.rpc,
      verifierAddress: state.snapshot.depositVerifier,
      proof: formatted,
      signal: ticket.signal,
    });
    if (!ticket.isCurrent()) return;
    state.verifierResult = result;
    announce(
      result.validProofAccepted && !result.tamperedValueAccepted
        ? 'Live BNB Chain verifier accepted the original proof and rejected value plus one.'
        : 'Live verifier returned an unexpected result.'
    );
  } catch (err) {
    if (!ticket.isCurrent()) return;
    state.verifierError = `On-chain verifier call failed: ${
      err instanceof Error ? err.message : String(err)
    }`;
    announce('On-chain verifier call failed.');
  } finally {
    if (ticket.isCurrent()) {
      state.verifierBusy = false;
      lifecycle.endOperation('verifier', ticket.signal);
      renderAll();
    }
  }
}

function handleGenerateStealth(): void {
  lifecycle.touchActivity();
  const next = deriveStealthReceivePreview(state.stealthState?.metaAddress);
  for (const buf of next.disposableBuffers) {
    lifecycle.registerSensitiveBuffer(buf);
  }
  state.stealthState = next;
  renderAll();
  announce('Derived a new one-time stealth receive address locally.');
}

async function handleBuildAndSaveReviewerCopy(): Promise<void> {
  lifecycle.touchActivity();
  const observation = getSelectedObservation();
  const quote = state.snapshot.quotes[state.shareAmount];
  const comparison = evaluateSnapshotComparison({
    quote,
    observation,
    mode: state.snapshot.source === 'live' && !isLiveStale() ? 'live' : 'replay',
  });
  if (!comparison.ok) return;

  const fields = buildReviewerFieldsFromState({
    snapshot: state.snapshot,
    observation,
    comparison,
  });
  const { payload, disposableBuffers } = await createReviewerCopy({
    fields,
    disclose: state.selectedDisclosures,
  });
  for (const buf of disposableBuffers) {
    lifecycle.registerSensitiveBuffer(buf);
  }

  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  lifecycle.registerObjectUrl(url);

  const link = document.createElement('a');
  link.href = url;
  link.download = `foldfare-reviewer-copy-block-${state.snapshot.blockNumber.toString()}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();

  state.reviewerPayload = payload;
  state.verifyInputJson = json;
  state.verifyExpectedRoot = payload.root;
  state.reviewerStatus = `Saved local reviewer copy (${payload.disclosedFields.length} disclosed fields; ${payload.omittedFieldCount} omitted).`;
  renderAll();
  announce('Reviewer copy saved locally.');
}

async function handleCopyReviewerJson(): Promise<void> {
  if (!state.reviewerPayload || !navigator.clipboard) return;
  lifecycle.touchActivity();
  const text = JSON.stringify(state.reviewerPayload, null, 2);
  await navigator.clipboard.writeText(text);
  state.reviewerStatus = 'Copied reviewer copy JSON to clipboard.';
  renderAll();
  announce('Reviewer copy JSON copied.');
}

async function handleRunOfflineVerifier(): Promise<void> {
  lifecycle.touchActivity();
  try {
    const parsed = JSON.parse(state.verifyInputJson) as unknown;
    state.verifyResult = await verifyReviewerCopy(parsed, state.verifyExpectedRoot);
  } catch (err) {
    state.verifyResult = {
      valid: false,
      root: null,
      expectedRootMatched: null,
      verifiedKeys: [],
      errors: [`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`],
    };
  }
  renderAll();
  announce(
    state.verifyResult.valid
      ? 'Offline reviewer copy verification passed.'
      : 'Offline reviewer copy verification failed.'
  );
}

// Primary interactive controls
primaryCompareBtn.addEventListener('click', () => {
  lifecycle.touchActivity();
  // Switching share quantity cancels any in-flight proof so stale proof never matches wrong share (T57)
  if (state.proofBusy) {
    terminateWorker();
    const cancelTicket = lifecycle.beginOperation('proof');
    lifecycle.endOperation('proof', cancelTicket.signal);
    state.proofBusy = false;
    state.proofStage = null;
  }
  pushUndoSnapshot();
  state.shareAmount = state.shareAmount === 10 ? 100 : 10;
  state.foldOpen = state.shareAmount === 100;
  state.proofOutput = null;
  state.verifierResult = null;
  state.reviewerPayload = null;
  renderAll();
  announce(`Switched comparison to ${state.shareAmount} ppUSDT.`);
});

dateSelectEl.addEventListener('change', () => {
  lifecycle.touchActivity();
  pushUndoSnapshot();
  state.observationId = Number(dateSelectEl.value);
  state.reviewerPayload = null;
  renderAll();
  announce(`Changed reference date to ${getSelectedObservation().shortDate}.`);
});

undoBtn.addEventListener('click', () => {
  if (!state.lastUndo) return;
  lifecycle.touchActivity();
  const prev = state.lastUndo;
  state.lastUndo = null;
  state.shareAmount = prev.shareAmount;
  state.observationId = prev.observationId;
  state.foldOpen = prev.foldOpen;
  state.slipOpen = prev.slipOpen;
  renderAll();
  announce('Undid last comparison change.');
});

resetBtn.addEventListener('click', () => {
  lifecycle.touchActivity();
  pushUndoSnapshot();
  state.snapshot = REPLAY_SNAPSHOT;
  state.shareAmount = 10;
  state.observationId = REPLAY_SNAPSHOT.observations[0]!.id;
  state.foldOpen = false;
  state.slipOpen = false;
  state.reviewerPayload = null;
  renderAll();
  announce('Reset to Dec 18 replay default.');
});

toggleSlipBtn.addEventListener('click', () => {
  lifecycle.touchActivity();
  pushUndoSnapshot();
  state.slipOpen = !state.slipOpen;
  renderAll();
  announce(state.slipOpen ? 'Opened perforated reviewer slip.' : 'Closed reviewer slip.');
});

clearHeaderBtn.addEventListener('click', () => {
  lifecycle.wipeAll();
  announce('Session cleared.');
});

// T58: Wipe on pagehide and BFCache pageshow(persisted)
window.addEventListener('pagehide', () => {
  lifecycle.wipeAll();
});

window.addEventListener('pageshow', (event: PageTransitionEvent) => {
  if (event.persisted) {
    lifecycle.wipeAll();
  }
});

// Reset idle timer on interaction
for (const evt of ['pointerdown', 'keydown'] as const) {
  window.addEventListener(
    evt,
    () => {
      lifecycle.touchActivity();
    },
    { passive: true }
  );
}

// Re-check 60s live freshness every 5s so stale live marker disappears automatically (T42)
freshnessInterval = setInterval(() => {
  if (state.snapshot.source === 'live' && isLiveStale()) {
    renderAll();
  }
}, 5_000);
void freshnessInterval;

// Initial immediate offline replay render
lifecycle.touchActivity();
renderAll();
