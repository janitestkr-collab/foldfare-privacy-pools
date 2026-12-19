import './polyfills.ts';
import { balance, entry, gas, relayFee, entryCost, getPlan, renderPlanner, type Inputs } from './ui/planner.ts';
import { day, parseBalance } from './domain/planner.ts';
import { formatTrimmedExactUnits as exact } from './domain/decimal.ts';
import {
  ENDPOINTS,
  REPLAY_SNAPSHOT,
  UNIT,
  type PublicDataSnapshot,
} from './domain/constants.ts';
import { deriveSnapshotPresentation } from './domain/guards.ts';
import { SessionLifecycle } from './domain/lifecycle.ts';
import {
  DEFAULT_DISCLOSED_FIELDS,
  createReviewerCopy,
  normalizeSelectedDisclosures,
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
import { checkPlan, type PlanCheck } from './services/plan-verifier.ts';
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

interface UndoEntry extends Inputs {
  readonly snapshot: PublicDataSnapshot;
  readonly observationId: number;
  readonly foldOpen: boolean;
  readonly slipOpen: boolean;
}

interface ProofBinding {
  readonly shareAmount: string;
  readonly snapshotKey: string;
  readonly commitment: string;
}

interface AppState extends Inputs {
  snapshot: PublicDataSnapshot;
  control: SampleDepositProofOutput['formattedProof'] | null;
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
  proofBinding: ProofBinding | null;
  verifierBusy: boolean;
  verifierResult: PlanCheck | null;
  verifierBinding: ProofBinding | null;
  verifierError: string | null;
  resolvedVerifierOverride: {
    readonly address: `0x${string}`;
    readonly blockNumber: bigint;
    readonly snapshotKey: string;
  } | null;
  stealthState: StealthPreviewState | null;
  selectedDisclosures: readonly DisclosableFieldKey[];
  reviewerPayload: ReviewerCopyPayload | null;
  reviewerStatus: string | null;
  verifyInputJson: string;
  verifyExpectedRoot: string;
  verifyInputAutoFilled: boolean;
  verifyResult: ReviewerVerificationResult | null;
}

function getSnapshotKey(snapshot: PublicDataSnapshot): string {
  return `${snapshot.source}:${snapshot.blockNumber.toString()}:${snapshot.blockHash.toLowerCase()}:${snapshot.depositVerifier.toLowerCase()}`;
}

function disclosuresEqual(
  a: readonly DisclosableFieldKey[],
  b: readonly DisclosableFieldKey[]
): boolean {
  const na = normalizeSelectedDisclosures(a);
  const nb = normalizeSelectedDisclosures(b);
  if (na.length !== nb.length) return false;
  for (let i = 0; i < na.length; i++) {
    if (na[i] !== nb[i]) return false;
  }
  return true;
}

function createInitialState(): AppState {
  return {
    snapshot: REPLAY_SNAPSHOT,
    shareAmount: '10',
    entryDate: day(REPLAY_SNAPSHOT.observations[0]!.timestamp),
    extraGas: '0', customFee: '', actualCost: '',
    control: null,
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
    proofBinding: null,
    verifierBusy: false,
    verifierResult: null,
    verifierBinding: null,
    verifierError: null,
    resolvedVerifierOverride: null,
    stealthState: null,
    selectedDisclosures: [...DEFAULT_DISCLOSED_FIELDS],
    reviewerPayload: null,
    reviewerStatus: null,
    verifyInputJson: '',
    verifyExpectedRoot: '',
    verifyInputAutoFilled: false,
    verifyResult: null,
  };
}

let state: AppState = createInitialState();
let activeWorker: Worker | null = null;
let freshnessInterval: ReturnType<typeof setInterval> | null = null;
let lastRenderedFreshLive = false;
let announceSeq = 0;
let refreshSeq = 0;
let pendingAnnounceRaf: number | null = null;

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

function cancelPendingAnnouncement(): void {
  announceSeq += 1;
  if (pendingAnnounceRaf !== null) {
    cancelAnimationFrame(pendingAnnounceRaf);
    pendingAnnounceRaf = null;
  }
}

function announce(message: string, expectedWipeGen?: number): void {
  cancelPendingAnnouncement();
  const capturedSeq = announceSeq;
  const capturedWipeGen = expectedWipeGen ?? lifecycle.getWipeGeneration();
  announcerEl.textContent = '';
  pendingAnnounceRaf = requestAnimationFrame(() => {
    pendingAnnounceRaf = null;
    if (capturedSeq !== announceSeq || lifecycle.getWipeGeneration() !== capturedWipeGen) {
      return;
    }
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
    cancelPendingAnnouncement();
    refreshSeq += 1;
    state = createInitialState();
    for (const panel of document.querySelectorAll<HTMLDetailsElement>('.planner details')) panel.open = false;
    lastRenderedFreshLive = false;
    announcerEl.textContent = '';
    // Explicitly clear any hidden slip band and residual DOM inputs/selects before re-render (Finding A / T58)
    for (const slip of document.querySelectorAll('.reviewer-slip-band')) {
      slip.replaceChildren();
    }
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

// Single cancel/clear helper for both proof & on-chain verifier channels (Finding 02)
function cancelAndClearProofAndVerifier(): void {
  terminateWorker();
  lifecycle.cancelOperation('proof');
  lifecycle.cancelOperation('verifier');
  state.proofBusy = false;
  state.proofStage = null;
  state.proofError = null;
  state.proofOutput = null;
  state.control = null;
  state.proofBinding = null;
  state.verifierBusy = false;
  state.verifierResult = null;
  state.verifierBinding = null;
  state.verifierError = null;
}

// Single cancel/clear helper for in-flight live public refresh (Finding C)
function cancelInFlightRefresh(clearMessages = false): void {
  const wasBusy = state.refreshBusy;
  refreshSeq += 1;
  lifecycle.cancelOperation('refresh');
  state.refreshBusy = false;
  if (clearMessages || wasBusy) {
    state.refreshStatus = null;
    state.refreshError = null;
    state.refreshWarnings = [];
  }
}

// Single invalidation helper for reviewer copy & in-flight save/copy (Findings 01, 04 & E)
function invalidateReviewerCopy(): void {
  lifecycle.cancelOperation('reviewer-save');
  lifecycle.cancelOperation('reviewer-copy');
  state.reviewerPayload = null;
  state.reviewerStatus = null;
  if (state.verifyInputAutoFilled) {
    lifecycle.cancelOperation('reviewer-verify');
    state.verifyInputJson = '';
    state.verifyExpectedRoot = '';
    state.verifyInputAutoFilled = false;
    state.verifyResult = null;
  }
}

function getSelectedObservation() {
  return (
    state.snapshot.observations.find((o) => o.id === state.observationId) ??
    state.snapshot.observations[0]!
  );
}

function isProofBoundToCurrent(): boolean {
  if (!state.proofOutput || !state.proofBinding) return false;
  return (
    state.proofBinding.shareAmount === state.shareAmount &&
    state.proofBinding.snapshotKey === getSnapshotKey(state.snapshot) &&
    state.proofBinding.commitment === state.proofOutput.commitment &&
    BigInt(state.proofOutput.valueAtomic) === parseBalance(state.shareAmount)
  );
}

function isVerifierBoundToCurrent(): boolean {
  if (!state.verifierResult || !state.verifierBinding || !isProofBoundToCurrent()) return false;
  return (
    state.verifierBinding.shareAmount === state.shareAmount &&
    state.verifierBinding.snapshotKey === getSnapshotKey(state.snapshot) &&
    state.verifierBinding.commitment === state.proofOutput!.commitment
  );
}

function pushUndoSnapshot(): void {
  state.lastUndo = {
    snapshot: state.snapshot,
    entryDate: state.entryDate,
    extraGas: state.extraGas, customFee: state.customFee, actualCost: state.actualCost,
    shareAmount: state.shareAmount,
    observationId: state.observationId,
    foldOpen: state.foldOpen,
    slipOpen: state.slipOpen,
  };
}

function isDefaultComparison(): boolean {
  return (
    state.snapshot.source === 'replay' &&
    state.shareAmount === '10' && state.extraGas === '0' && !state.customFee && !state.actualCost &&
    state.entryDate === day(REPLAY_SNAPSHOT.observations[0]!.timestamp) &&
    state.observationId === REPLAY_SNAPSHOT.observations[0]!.id &&
    !state.foldOpen &&
    !state.slipOpen &&
    !state.refreshBusy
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
  dateSelectEl.value = state.entryDate === day(getSelectedObservation().timestamp)
    ? String(state.observationId) : '';
}

function renderAll(): void {
  const presentation = deriveSnapshotPresentation({ snapshot: state.snapshot });
  lastRenderedFreshLive = presentation.isFreshLive;
  const plan = renderPlanner(state.snapshot, state, getSelectedObservation(), presentation.verdictLocked);
  syncDateSelect();
  undoBtn.disabled = state.lastUndo === null;
  resetBtn.disabled = isDefaultComparison();
  toggleSlipBtn.disabled = !plan;
  const nextAmount = plan?.shares === 10n * UNIT ? '100' : '10';
  primaryCompareBtn.dataset.amount = nextAmount;
  primaryCompareBtn.textContent = `Compare ${nextAmount} shares`;
  if (!plan) {
    headerContextEl.textContent = presentation.headerSuffix;
    receiptMount.replaceChildren();
    drawersMount.replaceChildren();
    return;
  }
  const { observation, comparison } = plan;

  const reviewerFields =
    comparison.ok && !presentation.verdictLocked
      ? buildReviewerFieldsFromState({
          snapshot: state.snapshot,
          observation,
          comparison, gasUsdt: plan.gasUsdt, overrides: plan.overrides,
        })
      : null;

  headerContextEl.textContent = `${observation.shortDate} reference · ${presentation.headerSuffix}`;

  toggleSlipBtn.setAttribute('aria-pressed', state.slipOpen ? 'true' : 'false');

  const normalizedDisclosures = normalizeSelectedDisclosures(state.selectedDisclosures);

  renderReceipt(receiptMount, {
    snapshot: state.snapshot,
    shareAmount: exact(plan.shares),
    gasUsdt: plan.gasUsdt, overrides: plan.overrides,
    observation,
    comparison,
    presentation,
    selectedDisclosures: normalizedDisclosures,
    reviewerFields,
    foldOpen: state.foldOpen,
    slipOpen: state.slipOpen,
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

  const currentSnapshotKey = getSnapshotKey(state.snapshot);
  const override =
    state.resolvedVerifierOverride &&
    state.resolvedVerifierOverride.snapshotKey === currentSnapshotKey
      ? state.resolvedVerifierOverride
      : null;
  const displayedVerifierAddress = override ? override.address : state.snapshot.depositVerifier;
  const displayedVerifierSourceNote = override
    ? `resolved live from PoolVault.depositVerifier() at pinned block ${override.blockNumber.toString()}`
    : state.snapshot.source === 'live'
      ? `queried from PoolVault.depositVerifier() at live block ${state.snapshot.blockNumber.toString()}`
      : `recorded from Dec 18 replay block ${state.snapshot.blockNumber.toString()} (re-queried live on check)`;

  const drawersState: DrawersState = {
    openDrawers: state.openDrawers,
    snapshot: state.snapshot,
    presentation,
    shareAmount: exact(plan.shares),
    observation,
    comparison,
    reviewerFields,
    refreshBusy: state.refreshBusy,
    refreshStatus: state.refreshStatus,
    refreshError: state.refreshError,
    refreshWarnings: state.refreshWarnings,
    proofBusy: state.proofBusy,
    proofStage: state.proofStage,
    proofError: state.proofError,
    proofOutput: state.proofOutput,
    proofMatchesCurrent: isProofBoundToCurrent(),
    verifierBusy: state.verifierBusy,
    verifierResult: state.verifierResult,
    verifierMatchesCurrent: isVerifierBoundToCurrent(),
    verifierError: state.verifierError,
    displayedVerifierAddress,
    displayedVerifierSourceNote,
    stealthState: state.stealthState,
    selectedDisclosures: normalizedDisclosures,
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
      state.selectedDisclosures = normalizeSelectedDisclosures([...set]);
      invalidateReviewerCopy();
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
      state.verifyInputAutoFilled = false;
      // Finding 09: immediately clear offline verify status and cancel in-flight verification on any edit
      lifecycle.cancelOperation('reviewer-verify');
      if (state.verifyResult !== null) {
        state.verifyResult = null;
        document.getElementById('reviewer-verify-result')?.remove();
      }
    },
    onRunOfflineVerifier: () => {
      void handleRunOfflineVerifier();
    },
  });
}

async function handleRefreshLive(): Promise<void> {
  lifecycle.touchActivity();
  refreshSeq += 1;
  const capturedRefreshSeq = refreshSeq;
  const ticket = lifecycle.beginOperation('refresh');
  state.refreshBusy = true;
  state.refreshError = null;
  state.refreshStatus = 'Reading pinned BSC block, router quotes, ASP root, and relayer quotes…';
  renderAll();

  const isRefreshCurrent = () =>
    capturedRefreshSeq === refreshSeq &&
    ticket.isCurrent() &&
    lifecycle.getWipeGeneration() === ticket.wipeGen;

  try {
    const result = await fetchLivePublicSnapshot({ signal: ticket.signal });
    if (!isRefreshCurrent()) return;

    if (result.snapshot.observations.length === 0) {
      throw new Error(
        'ASP rate-history returned no usable historical reference observations; keeping pinned replay.'
      );
    }

    state.snapshot = result.snapshot;
    state.resolvedVerifierOverride = null;
    if (!result.snapshot.observations.some((o) => o.id === state.observationId)) {
      state.observationId = result.snapshot.observations[0]!.id;
    }
    cancelAndClearProofAndVerifier();
    invalidateReviewerCopy();

    const presentation = deriveSnapshotPresentation({ snapshot: state.snapshot });
    state.refreshWarnings = result.warnings;
    state.refreshStatus = presentation.verdictLocked
      ? `Fetched block ${result.snapshot.blockNumber.toString()}, but live verdict is held due to safety checks.`
      : `Fetched live BNB Chain block ${result.snapshot.blockNumber.toString()} (both 10 & 100 ppUSDT quotes, block hash parity verified).`;
    state.refreshError = null;
    announce(
      presentation.verdictLocked
        ? `Public data loaded at block ${result.snapshot.blockNumber.toString()}; live verdict held.`
        : `Live public data loaded at block ${result.snapshot.blockNumber.toString()}.`,
      ticket.wipeGen
    );
  } catch (err) {
    if (!isRefreshCurrent()) return;
    // Finding 05 & F: restore pinned Dec 18 replay snapshot (block 140008501) with clean user-facing message
    state.snapshot = REPLAY_SNAPSHOT;
    state.resolvedVerifierOverride = null;
    if (!REPLAY_SNAPSHOT.observations.some((o) => o.id === state.observationId)) {
      state.observationId = REPLAY_SNAPSHOT.observations[0]!.id;
    }
    cancelAndClearProofAndVerifier();
    invalidateReviewerCopy();
    state.refreshWarnings = [];
    state.refreshError = `Live refresh failed; restored pinned Dec 18 replay (block ${REPLAY_SNAPSHOT.blockNumber.toString()}). ${
      err instanceof Error ? err.message : String(err)
    }`;
    state.refreshStatus = null;
    announce('Live refresh failed; restored pinned Dec 18 replay snapshot.', ticket.wipeGen);
  } finally {
    if (isRefreshCurrent()) {
      state.refreshBusy = false;
      lifecycle.endOperation('refresh', ticket.signal);
      renderAll();
    }
  }
}

function handleGenerateProof(): void {
  // Finding 02: lock regenerate while verifying on-chain
  if (state.verifierBusy) return;
  lifecycle.touchActivity();
  cancelAndClearProofAndVerifier();

  const expectedShareAmount = state.shareAmount;
  const expectedSnapshotKey = getSnapshotKey(state.snapshot);
  const ticket = lifecycle.beginOperation('proof');
  state.proofBusy = true;
  state.proofStage = 'Starting same-origin Groth16 Web Worker…';
  state.proofError = null;
  renderAll();

  const worker = new Worker(new URL('./workers/deposit-prover.worker.ts', import.meta.url), {
    type: 'module',
  });
  activeWorker = worker;

  const isBoundCurrent = () =>
    ticket.isCurrent() &&
    lifecycle.getWipeGeneration() === ticket.wipeGen &&
    state.shareAmount === expectedShareAmount &&
    getSnapshotKey(state.snapshot) === expectedSnapshotKey;

  worker.addEventListener('message', (event: MessageEvent<ProverWorkerResponse>) => {
    const msg = event.data;
    if (!msg || msg.gen !== ticket.gen || !isBoundCurrent()) {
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
      announce('Sample deposit proof failed.', ticket.wipeGen);
      return;
    }
    if (msg.type === 'result') {
      if (BigInt(msg.output.valueAtomic) !== parseBalance(expectedShareAmount)) {
        state.proofBusy = false;
        state.proofStage = null;
        state.proofError = 'Discarded proof whose public value did not match the selected share quantity.';
        lifecycle.endOperation('proof', ticket.signal);
        renderAll();
        return;
      }
      state.proofBusy = false;
      state.proofStage = null;
      state.proofOutput = msg.output;
      state.control = msg.control;
      state.proofBinding = {
        shareAmount: expectedShareAmount,
        snapshotKey: expectedSnapshotKey,
        commitment: msg.output.commitment,
      };
      lifecycle.endOperation('proof', ticket.signal);
      renderAll();
      announce(
        `Sample deposit proof verified locally in ${msg.output.durationMs} milliseconds.`,
        ticket.wipeGen
      );
    }
  });

  worker.addEventListener('error', (err) => {
    if (!isBoundCurrent()) return;
    state.proofBusy = false;
    state.proofStage = null;
    state.proofError = err.message || 'Prover Web Worker encountered an error.';
    lifecycle.endOperation('proof', ticket.signal);
    renderAll();
  });

  const request: ProverWorkerRequest = {
    type: 'prove',
    gen: ticket.gen,
    baseUrl: window.location.href,
    sharesAtomic: parseBalance(expectedShareAmount),
  };
  worker.postMessage(request);
}

async function handleCheckProofOnChain(): Promise<void> {
  if (!isProofBoundToCurrent() || !state.proofOutput || !state.proofBinding || state.proofBusy) {
    return;
  }
  lifecycle.touchActivity();

  const bound: ProofBinding = { ...state.proofBinding };
  const proofToCheck = state.proofOutput;
  const snapshotExpectedVerifier = state.snapshot.depositVerifier;
  const ticket = lifecycle.beginOperation('verifier');

  state.verifierBusy = true;
  state.verifierError = null;
  state.verifierResult = null;
  state.verifierBinding = null;
  renderAll();

  const isBoundCurrent = () =>
    ticket.isCurrent() &&
    lifecycle.getWipeGeneration() === ticket.wipeGen &&
    state.shareAmount === bound.shareAmount &&
    getSnapshotKey(state.snapshot) === bound.snapshotKey &&
    state.proofOutput?.commitment === bound.commitment &&
    state.proofBinding?.commitment === bound.commitment;

  try {
    if (!state.control) throw new Error('Generate the proof again.');
    const result = await checkPlan({
      rpcUrl: ENDPOINTS.rpc,
      verifierAddress: snapshotExpectedVerifier,
      control: state.control,
      local: proofToCheck.formattedProof,
      shares: parseBalance(bound.shareAmount),
      signal: ticket.signal,
    });
    if (!isBoundCurrent()) return;

    state.verifierResult = result;
    state.verifierBinding = bound;
    state.resolvedVerifierOverride = {
      address: result.verifierAddress,
      blockNumber: result.verifierResolvedAtBlock,
      snapshotKey: bound.snapshotKey,
    };
    announce(
      result.validProofAccepted && !result.tamperedValueAccepted && result.localAccepted && !result.localTamperedAccepted
        ? `Local replay and BNB public control passed at block ${result.blockNumber.toString()}.`
        : 'Live verifier returned an unexpected result.',
      ticket.wipeGen
    );
  } catch (err) {
    if (!isBoundCurrent()) return;
    state.verifierError = `On-chain verifier call failed: ${
      err instanceof Error ? err.message : String(err)
    }`;
    announce('On-chain verifier call failed.', ticket.wipeGen);
  } finally {
    if (ticket.isCurrent() && lifecycle.getWipeGeneration() === ticket.wipeGen) {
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
  const { observation, comparison, gasUsdt, overrides } = getPlan(state.snapshot, state, getSelectedObservation());
  const presentation = deriveSnapshotPresentation({ snapshot: state.snapshot });
  if (!presentation.canSaveReviewerCopy) return;

  const selected = normalizeSelectedDisclosures(state.selectedDisclosures);
  if (selected.length === 0) return;

  if (!comparison.ok) return;

  const boundShareAmount = state.shareAmount;
  const boundSnapshotKey = getSnapshotKey(state.snapshot);
  const boundObservationId = state.observationId;
  const ticket = lifecycle.beginOperation('reviewer-save');

  const isStillValid = () =>
    ticket.isCurrent() &&
    lifecycle.getWipeGeneration() === ticket.wipeGen &&
    state.shareAmount === boundShareAmount &&
    getSnapshotKey(state.snapshot) === boundSnapshotKey &&
    state.observationId === boundObservationId &&
    disclosuresEqual(state.selectedDisclosures, selected);

  const fields = buildReviewerFieldsFromState({
    snapshot: state.snapshot,
    observation,
    comparison, gasUsdt, overrides,
  });

  try {
    const { payload, disposableBuffers } = await createReviewerCopy({
      fields,
      disclose: selected,
      signal: ticket.signal,
    });

    // Always zero temporary salt buffers immediately after payload construction (Finding 01)
    for (const buf of disposableBuffers) {
      buf.fill(0);
    }

    if (!isStillValid()) return;

    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json' });

    if (!isStillValid()) return;
    const url = URL.createObjectURL(blob);
    lifecycle.registerObjectUrl(url);

    if (!isStillValid()) {
      URL.revokeObjectURL(url);
      return;
    }

    const link = document.createElement('a');
    link.href = url;
    link.download = `foldfare-reviewer-copy-block-${state.snapshot.blockNumber.toString()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();

    if (!isStillValid()) return;

    state.reviewerPayload = payload;
    state.verifyInputJson = json;
    state.verifyExpectedRoot = payload.root;
    state.verifyInputAutoFilled = true;
    state.verifyResult = null;
    state.reviewerStatus = `Saved local reviewer copy (${payload.disclosedFields.length} disclosed fields; ${payload.omittedFieldCount} omitted).`;
    renderAll();
    announce('Reviewer copy saved locally.', ticket.wipeGen);
  } catch {
    // Aborted or superseded saves silently exit without touching DOM/ARIA
  } finally {
    lifecycle.endOperation('reviewer-save', ticket.signal);
  }
}

async function handleCopyReviewerJson(): Promise<void> {
  if (!state.reviewerPayload || !navigator.clipboard) return;
  lifecycle.touchActivity();

  const payloadRef = state.reviewerPayload;
  const ticket = lifecycle.beginOperation('reviewer-copy');
  const text = JSON.stringify(payloadRef, null, 2);

  try {
    if (!ticket.isCurrent() || lifecycle.getWipeGeneration() !== ticket.wipeGen) return;
    await navigator.clipboard.writeText(text);
    if (
      !ticket.isCurrent() ||
      lifecycle.getWipeGeneration() !== ticket.wipeGen ||
      state.reviewerPayload !== payloadRef
    ) {
      return;
    }
    state.reviewerStatus =
      'Copied reviewer copy JSON to clipboard. Note: Clear wipes browser memory, not data already written to the system clipboard.';
    renderAll();
    announce('Reviewer copy JSON copied to clipboard.', ticket.wipeGen);
  } catch {
    if (
      !ticket.isCurrent() ||
      lifecycle.getWipeGeneration() !== ticket.wipeGen ||
      state.reviewerPayload !== payloadRef
    ) {
      return;
    }
    state.reviewerStatus = 'Clipboard write was blocked by the browser.';
    renderAll();
  } finally {
    lifecycle.endOperation('reviewer-copy', ticket.signal);
  }
}

async function handleRunOfflineVerifier(): Promise<void> {
  lifecycle.touchActivity();
  const ticket = lifecycle.beginOperation('reviewer-verify');
  const inputJson = state.verifyInputJson;
  const expectedRoot = state.verifyExpectedRoot;

  let result: ReviewerVerificationResult;
  try {
    const parsed = JSON.parse(inputJson) as unknown;
    result = await verifyReviewerCopy(parsed, expectedRoot);
  } catch (err) {
    result = {
      valid: false,
      root: null,
      expectedRootMatched: null,
      verifiedKeys: [],
      errors: [`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  // Finding 01 & 09: verify ticket, wipe generation, and current inputs before DOM/state/ARIA
  if (
    !ticket.isCurrent() ||
    lifecycle.getWipeGeneration() !== ticket.wipeGen ||
    state.verifyInputJson !== inputJson ||
    state.verifyExpectedRoot !== expectedRoot
  ) {
    lifecycle.endOperation('reviewer-verify', ticket.signal);
    return;
  }

  state.verifyResult = result;
  lifecycle.endOperation('reviewer-verify', ticket.signal);
  renderAll();
  announce(
    result.valid
      ? 'Offline reviewer copy verification passed.'
      : 'Offline reviewer copy verification failed.',
    ticket.wipeGen
  );
}

function editPlan(change: Partial<Inputs>, saveUndo = true) {
  lifecycle.touchActivity();
  cancelAndClearProofAndVerifier();
  invalidateReviewerCopy();
  if (saveUndo) pushUndoSnapshot();
  Object.assign(state, change);
  const sample = state.snapshot.observations.find(o => day(o.timestamp) === state.entryDate);
  if (sample) state.observationId = sample.id;
  state.foldOpen = state.shareAmount !== '10';
  state.slipOpen = false;
  renderAll();
}

for (const [field, key] of [[balance, 'shareAmount'], [entry, 'entryDate'], [gas, 'extraGas'],
  [relayFee, 'customFee'], [entryCost, 'actualCost']] as const) {
  let firstEdit = true;
  field.addEventListener('focus', () => { firstEdit = true; });
  field.addEventListener('input', () => {
    editPlan({ [key]: field.value }, firstEdit);
    firstEdit = false;
  });
}
for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-preset]')) {
  btn.addEventListener('click', () => editPlan({shareAmount: btn.dataset.preset!}));
}
document.getElementById('threshold')!.addEventListener('click', () => {
  const { threshold } = getPlan(state.snapshot, state, getSelectedObservation());
  if (threshold !== null) editPlan({ shareAmount: exact(threshold) });
});
primaryCompareBtn.addEventListener('click', () => {
  editPlan({shareAmount: primaryCompareBtn.dataset.amount!});
});

document.getElementById('open-proof')!.addEventListener('click', () => {
  state.openDrawers.proof = true;
  renderAll();
  document.querySelector<HTMLElement>('#drawer-proof summary')?.focus();
  document.getElementById('drawer-proof')?.scrollIntoView({block:'start'});
});

document.getElementById('export-plan')!.addEventListener('click', () => {
  const snapshot = state.snapshot;
  const presentation = deriveSnapshotPresentation({snapshot});
  if (presentation.verdictLocked) return;
  const { comparison: c, observation, threshold, gasUsdt, dragBps, overrides } = getPlan(snapshot, state, getSelectedObservation());
  if (!c.ok) return;
  const proof = isProofBoundToCurrent() ? state.proofOutput : null;
  const check = isVerifierBoundToCurrent() ? state.verifierResult : null;
  const summary = {
    scope: 'Private unsigned estimate only. No withdrawal proof, membership or execution.',
    source: presentation.status, block: String(snapshot.blockNumber), asOf: snapshot.blockTimestamp,
    entryDate: state.entryDate, interpolated: observation.id === -2,
    actualEntryCostUsdt: overrides.entryCostUsdt === undefined ? null : exact(overrides.entryCostUsdt),
    customRelay: overrides.relayFeeShares !== undefined,
    entryRate: exact(observation.exchangeRate), exitRate: exact(snapshot.currentExchangeRate),
    ppUSDT: exact(c.quantityShares), relayPpUSDT: exact(c.relayFeeShares), bufferBps: 30,
    extraGasUsdt: exact(gasUsdt), dragBps: Number(dragBps),
    breakEvenPpUSDT: threshold === null ? null : exact(threshold),
    netUsdt: exact(c.afterBufferUsdt), deltaUsdt: exact(c.deltaUsdt),
    localSampleDeposit: proof && { commitment: proof.commitment, valueAtomic: proof.valueAtomic,
      accepted: proof.localVerified, plusOneAccepted: proof.tamperedLocalVerified },
    verifier: check && { address: check.verifierAddress, block: String(check.blockNumber),
      runtimeHash: check.runtimeHash,
      localReplay: { accepted: check.localAccepted, plusOneAccepted: check.localTamperedAccepted },
      rpcFixed10Only: { accepted: check.validProofAccepted, plusOneAccepted: check.tamperedValueAccepted } },
  };
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(summary, null, 2)], {type:'application/json'}));
  lifecycle.registerObjectUrl(link.href);
  link.download = 'foldfare-private-plan.json';
  link.click();
  announce('Saved a private plan containing the balance and entry date.');
});

dateSelectEl.addEventListener('change', () => {
  const sample = state.snapshot.observations.find(o => o.id === Number(dateSelectEl.value));
  if (sample) editPlan({entryDate: day(sample.timestamp)});
  announce(`Changed reference date to ${getSelectedObservation().shortDate}.`);
});

undoBtn.addEventListener('click', () => {
  if (!state.lastUndo) return;
  lifecycle.touchActivity();
  cancelInFlightRefresh(false);
  cancelAndClearProofAndVerifier();
  invalidateReviewerCopy();
  const prev = state.lastUndo;
  state.lastUndo = null;
  state.shareAmount = prev.shareAmount;
  state.entryDate = prev.entryDate;
  state.extraGas = prev.extraGas;
  state.customFee = prev.customFee;
  state.actualCost = prev.actualCost;
  state.snapshot = prev.snapshot;
  state.observationId = prev.observationId;
  state.foldOpen = prev.foldOpen;
  state.slipOpen = prev.slipOpen;
  renderAll();
  announce('Undid last comparison change.');
});

resetBtn.addEventListener('click', () => {
  lifecycle.touchActivity();
  cancelInFlightRefresh(true);
  cancelAndClearProofAndVerifier();
  invalidateReviewerCopy();
  pushUndoSnapshot();
  state.snapshot = REPLAY_SNAPSHOT;
  state.resolvedVerifierOverride = null;
  state.shareAmount = '10';
  state.entryDate = day(REPLAY_SNAPSHOT.observations[0]!.timestamp);
  state.extraGas = '0';
  state.customFee = '';
  state.actualCost = '';
  state.observationId = REPLAY_SNAPSHOT.observations[0]!.id;
  state.foldOpen = false;
  state.slipOpen = false;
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

// Re-check 60s live freshness every 5s so stale live marker transitions cleanly to Expired observation (T42 / Finding 05)
freshnessInterval = setInterval(() => {
  if (state.snapshot.source === 'live') {
    const presentation = deriveSnapshotPresentation({ snapshot: state.snapshot });
    if (lastRenderedFreshLive && !presentation.isFreshLive) {
      renderAll();
    }
  }
}, 5_000);
void freshnessInterval;

// Initial immediate offline replay render
lifecycle.touchActivity();
renderAll();
