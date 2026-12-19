import type { Overrides } from '../domain/planner.ts';
import type { ComparisonResult } from '../domain/comparison.ts';
import type { PublicDataSnapshot, RateObservation } from '../domain/constants.ts';
import { formatDisplayUnits } from '../domain/decimal.ts';
import type { SnapshotPresentation } from '../domain/guards.ts';
import {
  buildReviewerSlipPreview, profitNotice,
  type DisclosableFieldKey,
  type ReviewerAllFields,
} from '../domain/reviewer-copy.ts';

export interface ReceiptViewModel {
  readonly snapshot: PublicDataSnapshot;
  readonly shareAmount: string;
  readonly gasUsdt: bigint;
  readonly overrides: Overrides;
  readonly observation: RateObservation;
  readonly comparison: ComparisonResult;
  readonly presentation: SnapshotPresentation;
  readonly selectedDisclosures: readonly DisclosableFieldKey[];
  readonly reviewerFields: ReviewerAllFields | null;
  readonly foldOpen: boolean;
  readonly slipOpen: boolean;
  readonly onToggleFold: () => void;
}

interface ReceiptDomRefs {
  readonly sheet: HTMLElement;
  readonly body: HTMLDivElement;
  readonly shareLine: HTMLParagraphElement;
  readonly verdictDot: HTMLSpanElement;
  readonly verdictHeading: HTMLHeadingElement;
  readonly causeLine: HTMLParagraphElement;
  readonly scenarioNote: HTMLParagraphElement;
  readonly rowsList: HTMLUListElement;
  readonly rowItems: readonly {
    readonly li: HTMLLIElement;
    readonly label: HTMLSpanElement;
    readonly value: HTMLSpanElement;
  }[];
  readonly caption: HTMLParagraphElement;
  readonly exactHint: HTMLParagraphElement;
  readonly foldBtn: HTMLButtonElement;
  readonly perfBand: HTMLDivElement;
  readonly slipBand: HTMLDivElement;
  onToggleFold: () => void;
}

const mountedRefs = new WeakMap<HTMLElement, ReceiptDomRefs>();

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

function createReceiptSkeleton(mount: HTMLElement, onToggleFold: () => void): ReceiptDomRefs {
  mount.replaceChildren();

  const sheet = el('article', 'receipt-sheet is-folded');
  sheet.setAttribute('aria-label', 'Exit cost comparison receipt');

  // Subtle diagonal crease overlay when opened
  const creaseSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  creaseSvg.setAttribute('class', 'receipt-crease-overlay');
  creaseSvg.setAttribute('viewBox', '0 0 440 340');
  creaseSvg.setAttribute('preserveAspectRatio', 'none');
  creaseSvg.setAttribute('aria-hidden', 'true');
  const creaseLine = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  creaseLine.setAttribute('x1', '0');
  creaseLine.setAttribute('y1', '148');
  creaseLine.setAttribute('x2', '440');
  creaseLine.setAttribute('y2', '212');
  creaseLine.setAttribute('stroke', 'rgba(14, 15, 12, 0.05)');
  creaseLine.setAttribute('stroke-width', '1.5');
  creaseSvg.appendChild(creaseLine);
  sheet.appendChild(creaseSvg);

  const body = el('div', 'receipt-body');

  const shareLine = el('p', 'receipt-share-line');
  body.appendChild(shareLine);

  const verdictRow = el('div', 'receipt-verdict-row');
  const verdictDot = el('span', 'verdict-mark');
  verdictDot.setAttribute('aria-hidden', 'true');
  verdictRow.appendChild(verdictDot);

  const verdictHeading = el('h2', 'receipt-verdict');
  verdictHeading.id = 'receipt-verdict-heading';
  verdictRow.appendChild(verdictHeading);
  body.appendChild(verdictRow);

  const causeLine = el('p', 'receipt-cause');
  body.appendChild(causeLine);

  const scenarioNote = el('p', 'receipt-scenario-note');
  scenarioNote.hidden = true;
  body.appendChild(scenarioNote);

  const rowsList = el('ul', 'receipt-rows');
  rowsList.setAttribute('role', 'list');

  const rowItems: { li: HTMLLIElement; label: HTMLSpanElement; value: HTMLSpanElement }[] = [];
  for (let i = 0; i < 4; i++) {
    const li = el('li', i === 3 ? 'receipt-row is-buffer-row is-tucked' : 'receipt-row');
    const label = el('span', 'receipt-row-label');
    const value = el('span', 'receipt-row-value');
    li.appendChild(label);
    li.appendChild(value);
    rowsList.appendChild(li);
    rowItems.push({ li, label, value });
  }
  body.appendChild(rowsList);

  const caption = el('p', 'receipt-caption', 'Before BNB conversion');
  body.appendChild(caption);

  const exactHint = el('p', 'receipt-exact-hint');
  exactHint.hidden = true;
  body.appendChild(exactHint);

  // Geometric SVG Dog-Ear Corner Toggle: kept mounted across toggles to preserve keyboard focus & transitions (Finding 11)
  // Geometry (112x74) keeps "30 bp buffer" cleanly below and right of the diagonal crease.
  const foldBtn = el('button', 'fold-corner-btn');
  foldBtn.id = 'btn-fold-corner';
  foldBtn.type = 'button';
  foldBtn.setAttribute('aria-expanded', 'false');

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'fold-svg');
  svg.setAttribute('viewBox', '0 0 112 74');
  svg.setAttribute('aria-hidden', 'true');

  const under = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  under.setAttribute('class', 'fold-under-tri');
  under.setAttribute('points', '112,0 112,74 10,74');
  svg.appendChild(under);

  const flap = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  flap.setAttribute('class', 'fold-flap-tri');
  flap.setAttribute('points', '112,0 38,14 10,74');
  svg.appendChild(flap);

  const crease = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  crease.setAttribute('class', 'fold-crease-line');
  crease.setAttribute('x1', '112');
  crease.setAttribute('y1', '0');
  crease.setAttribute('x2', '10');
  crease.setAttribute('y2', '74');
  svg.appendChild(crease);

  foldBtn.appendChild(svg);
  foldBtn.appendChild(el('span', 'fold-corner-label', '30 bp buffer'));
  body.appendChild(foldBtn);

  sheet.appendChild(body);

  // Twin-notch perforation + flat full-width Reviewer Slip band
  const perfBand = el('div', 'perforation-band');
  perfBand.setAttribute('aria-hidden', 'true');
  perfBand.appendChild(el('span', 'slip-cutout is-left'));
  perfBand.appendChild(el('span', 'perforation-rule'));
  perfBand.appendChild(el('span', 'slip-cutout is-right'));
  perfBand.hidden = true;
  sheet.appendChild(perfBand);

  const slipBand = el('div', 'reviewer-slip-band');
  slipBand.setAttribute('aria-label', 'Reviewer copy slip preview');
  slipBand.hidden = true;
  sheet.appendChild(slipBand);

  mount.appendChild(sheet);

  const refs: ReceiptDomRefs = {
    sheet,
    body,
    shareLine,
    verdictDot,
    verdictHeading,
    causeLine,
    scenarioNote,
    rowsList,
    rowItems,
    caption,
    exactHint,
    foldBtn,
    perfBand,
    slipBand,
    onToggleFold,
  };

  foldBtn.addEventListener('click', () => {
    refs.onToggleFold();
  });

  mountedRefs.set(mount, refs);
  return refs;
}

export function renderReceipt(mount: HTMLElement, vm: ReceiptViewModel): void {
  let refs = mountedRefs.get(mount);
  if (!refs || !mount.contains(refs.sheet)) {
    refs = createReceiptSkeleton(mount, vm.onToggleFold);
  } else {
    refs.onToggleFold = vm.onToggleFold;
  }

  const isOpened = vm.shareAmount === '100' || vm.foldOpen;
  refs.sheet.classList.toggle('is-opened', isOpened);
  refs.sheet.classList.toggle('is-folded', !isOpened);
  refs.body.classList.toggle('has-slip', vm.slipOpen);

  refs.shareLine.textContent = vm.slipOpen
    ? `${vm.shareAmount} ppUSDT · ${vm.presentation.receiptModeTag}`
    : `${vm.shareAmount} ppUSDT`;

  const locked = vm.presentation.verdictLocked;
  if (locked) {
    refs.verdictDot.hidden = true;
    refs.verdictHeading.textContent = 'Verdict held';
    refs.causeLine.textContent =
      vm.presentation.verdictHeldReason ??
      'Live safety checks disagreed; verdict and export are held.';
    refs.scenarioNote.hidden = true;
    refs.scenarioNote.textContent = '';
    refs.rowsList.hidden = true;
    refs.caption.hidden = true;
    refs.exactHint.hidden = true;
    refs.exactHint.textContent = '';
    refs.foldBtn.hidden = true;
  } else if (!vm.comparison.ok) {
    refs.verdictDot.hidden = true;
    refs.verdictHeading.textContent = 'Preview paused';
    refs.causeLine.textContent = vm.comparison.message;
    refs.scenarioNote.hidden = true;
    refs.scenarioNote.textContent = '';
    refs.rowsList.hidden = true;
    refs.caption.hidden = true;
    refs.exactHint.hidden = true;
    refs.exactHint.textContent = '';
    refs.foldBtn.hidden = true;
  } else {
    refs.verdictDot.hidden = false;
    refs.verdictDot.className = `verdict-mark ${
      vm.comparison.verdict === 'Short'
        ? 'is-short'
        : vm.comparison.verdict === 'Covered'
          ? 'is-covered'
          : 'is-even'
    }`;
    refs.verdictHeading.textContent = vm.comparison.headlineVerdict;
    refs.causeLine.textContent = (vm.overrides.relayFeeShares === undefined ? vm.comparison.causeLine : 'After custom relay fee and 30 bp buffer') + (vm.gasUsdt ? ' + extra gas' : '');

    if (vm.presentation.status === 'expired') {
      refs.scenarioNote.hidden = false;
      refs.scenarioNote.textContent = `Expired observation (block ${vm.snapshot.blockNumber.toString()}, older than 60s); refresh public data or Reset for the pinned Dec 18 replay.`;
    } else {
      refs.scenarioNote.hidden = true;
      refs.scenarioNote.textContent = '';
    }

    if (vm.slipOpen) {
      refs.rowsList.hidden = true;
      refs.caption.hidden = true;
      refs.exactHint.hidden = true;
      refs.exactHint.textContent = '';
      refs.foldBtn.hidden = true;
    } else {
      const items: readonly { readonly label: string; readonly value: string }[] = [
        {
          label: vm.overrides.entryCostUsdt !== undefined ? 'Actual entry cost' : `Entry estimate (${vm.observation.shortDate})`,
          value: `${formatDisplayUnits(vm.comparison.referenceValueUsdt, 18, 4)} USDT`,
        },
        {
          label: 'Redemption preview',
          value: `${formatDisplayUnits(vm.comparison.grossWithdrawUsdt, 18, 4)} USDT`,
        },
        {
          label: vm.overrides.relayFeeShares === undefined ? 'After relay estimate' : 'After custom relay fee',
          value: `${formatDisplayUnits(vm.comparison.afterRelayUsdt, 18, 4)} USDT`,
        },
        {
          label: vm.gasUsdt ? 'After buffer + gas' : 'After 30 bp swap buffer',
          value: `${formatDisplayUnits(vm.comparison.afterBufferUsdt, 18, 4)} USDT`,
        },
      ];

      for (let i = 0; i < 4; i++) {
        const slot = refs.rowItems[i]!;
        const data = items[i]!;
        slot.label.textContent = data.label;
        slot.value.textContent = data.value;
      }
      refs.rowItems[3]!.li.classList.toggle('is-tucked', !vm.foldOpen);
      refs.rowsList.hidden = false;
      refs.caption.hidden = false;

      if (vm.comparison.deltaDisplay.minimalUnitNote) {
        refs.exactHint.hidden = false;
        refs.exactHint.textContent = `Exact delta: ${vm.comparison.deltaDisplay.minimalUnitNote}`;
      } else {
        refs.exactHint.hidden = true;
        refs.exactHint.textContent = '';
      }

      refs.foldBtn.hidden = false;
      refs.foldBtn.setAttribute('aria-expanded', vm.foldOpen ? 'true' : 'false');
      refs.foldBtn.setAttribute(
        'aria-label',
        vm.foldOpen
          ? 'Fold corner to tuck 30 bp swap buffer emphasis'
          : 'Unfold corner to inspect 30 bp swap buffer'
      );
    }
  }

  // Slip band synced with selectedDisclosures; always clear children when closed or wiped (Finding A / T58)
  refs.perfBand.hidden = !vm.slipOpen;
  refs.slipBand.hidden = !vm.slipOpen;
  refs.slipBand.replaceChildren();
  if (vm.slipOpen) {
    if (locked || !vm.reviewerFields) {
      refs.slipBand.appendChild(el('p', 'slip-caption', 'Reviewer copy held'));
      refs.slipBand.appendChild(
        el(
          'p',
          'slip-excluded',
          vm.presentation.verdictHeldReason ??
            'Unavailable while comparison preview is paused.'
        )
      );
    } else {
      const preview = buildReviewerSlipPreview({
        selected: vm.selectedDisclosures,
        fields: vm.reviewerFields,
        blockNumber: vm.snapshot.blockNumber,
      });
      refs.slipBand.appendChild(el('p', 'slip-caption', preview.caption));
      for (const line of preview.lines) {
        if (line.atomicValue !== null) {
          const p = el('p', 'slip-line', `${line.label}: ${line.value}`);
          p.dataset.fieldKey = line.key;
          refs.slipBand.appendChild(p);
          const atomicEl = el('p', 'slip-atomic', line.atomicValue);
          atomicEl.dataset.fieldKey = `${line.key}-atomic`;
          refs.slipBand.appendChild(atomicEl);
        } else {
          const p = el('p', 'slip-line', line.value);
          p.dataset.fieldKey = line.key;
          refs.slipBand.appendChild(p);
        }
      }
      refs.slipBand.appendChild(
        el(
          'p',
          preview.includesNumeric ? 'slip-excluded is-warning' : 'slip-excluded',
          preview.excludedNote + ' ' + profitNotice(preview.selectedFields)
        )
      );
    }
  }
}
