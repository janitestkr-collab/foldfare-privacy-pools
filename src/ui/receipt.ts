import type { ComparisonResult } from '../domain/comparison.ts';
import type { PublicDataSnapshot, RateObservation, StandardShareAmount } from '../domain/constants.ts';
import { formatDisplayUnits } from '../domain/decimal.ts';

export interface ReceiptViewModel {
  readonly snapshot: PublicDataSnapshot;
  readonly shareAmount: StandardShareAmount;
  readonly observation: RateObservation;
  readonly comparison: ComparisonResult;
  readonly foldOpen: boolean;
  readonly slipOpen: boolean;
  readonly isStaleLive: boolean;
  readonly onToggleFold: () => void;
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

export function renderReceipt(mount: HTMLElement, vm: ReceiptViewModel): void {
  mount.replaceChildren();

  const sheet = el('article', 'receipt-sheet');
  sheet.setAttribute('aria-label', 'Exit cost comparison receipt');
  if (vm.shareAmount === 100 || vm.foldOpen) {
    sheet.classList.add('is-opened');
  } else {
    sheet.classList.add('is-folded');
  }

  // Subtle diagonal crease overlay when opened (matches mobile North Star)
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

  const body = el('div', vm.slipOpen ? 'receipt-body has-slip' : 'receipt-body');

  const modeTag =
    vm.snapshot.source === 'live' && !vm.isStaleLive && vm.snapshot.aspRootsMatch
      ? 'Live'
      : 'Replay';
  const shareText = vm.slipOpen
    ? `${vm.shareAmount} ppUSDT · ${modeTag}`
    : `${vm.shareAmount} ppUSDT`;
  body.appendChild(el('p', 'receipt-share-line', shareText));

  if (!vm.comparison.ok) {
    const abortHead = el('h2', 'receipt-verdict', 'Preview paused');
    body.appendChild(abortHead);
    body.appendChild(el('p', 'receipt-cause', vm.comparison.message));
  } else {
    const verdictRow = el('div', 'receipt-verdict-row');
    const dot = el(
      'span',
      `verdict-mark ${
        vm.comparison.verdict === 'Short'
          ? 'is-short'
          : vm.comparison.verdict === 'Covered'
            ? 'is-covered'
            : 'is-even'
      }`
    );
    dot.setAttribute('aria-hidden', 'true');
    verdictRow.appendChild(dot);

    const verdictHeading = el('h2', 'receipt-verdict', vm.comparison.headlineVerdict);
    verdictHeading.id = 'receipt-verdict-heading';
    verdictRow.appendChild(verdictHeading);
    body.appendChild(verdictRow);

    body.appendChild(el('p', 'receipt-cause', vm.comparison.causeLine));

    if (vm.comparison.mode === 'scenario') {
      body.appendChild(
        el(
          'p',
          'receipt-scenario-note',
          'Scenario: mixed reference and example quote; actionable live markers removed.'
        )
      );
    } else if (vm.snapshot.source === 'live' && vm.isStaleLive) {
      body.appendChild(
        el(
          'p',
          'receipt-scenario-note',
          'Observation is older than 60 seconds; refresh public data for a current reading.'
        )
      );
    }

    if (!vm.slipOpen) {
      const rows = el('ul', 'receipt-rows');
      rows.setAttribute('role', 'list');

      const items: readonly {
        readonly label: string;
        readonly value: string;
        readonly isBuffer?: boolean;
      }[] = [
        {
          label: `Public reference (${vm.observation.shortDate})`,
          value: `${formatDisplayUnits(vm.comparison.referenceValueUsdt, 18, 4)} USDT`,
        },
        {
          label: 'Redemption preview',
          value: `${formatDisplayUnits(vm.comparison.grossWithdrawUsdt, 18, 4)} USDT`,
        },
        {
          label: 'After relay estimate',
          value: `${formatDisplayUnits(vm.comparison.afterRelayUsdt, 18, 4)} USDT`,
        },
        {
          label: 'After 30 bp swap buffer',
          value: `${formatDisplayUnits(vm.comparison.afterBufferUsdt, 18, 4)} USDT`,
          isBuffer: true,
        },
      ];

      for (const item of items) {
        const li = el(
          'li',
          item.isBuffer
            ? `receipt-row is-buffer-row${vm.foldOpen ? '' : ' is-tucked'}`
            : 'receipt-row'
        );
        li.appendChild(el('span', 'receipt-row-label', item.label));
        li.appendChild(el('span', 'receipt-row-value', item.value));
        rows.appendChild(li);
      }
      body.appendChild(rows);

      body.appendChild(el('p', 'receipt-caption', 'Before BNB conversion'));
      if (vm.comparison.deltaDisplay.minimalUnitNote) {
        body.appendChild(
          el('p', 'receipt-exact-hint', `Exact delta: ${vm.comparison.deltaDisplay.minimalUnitNote}`)
        );
      }

      // Geometric SVG Dog-Ear Corner Toggle (guaranteed clear of 9.9747 USDT via 76px bottom pad)
      const foldBtn = el('button', 'fold-corner-btn');
      foldBtn.id = 'btn-fold-corner';
      foldBtn.type = 'button';
      foldBtn.setAttribute('aria-expanded', vm.foldOpen ? 'true' : 'false');
      foldBtn.setAttribute(
        'aria-label',
        vm.foldOpen
          ? 'Fold corner to tuck 30 bp swap buffer emphasis'
          : 'Unfold corner to inspect 30 bp swap buffer'
      );

      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'fold-svg');
      svg.setAttribute('viewBox', '0 0 92 70');
      svg.setAttribute('aria-hidden', 'true');

      const under = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      under.setAttribute('class', 'fold-under-tri');
      under.setAttribute('points', '92,0 92,70 0,70');
      svg.appendChild(under);

      const flap = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      flap.setAttribute('class', 'fold-flap-tri');
      flap.setAttribute('points', '92,0 24,14 0,70');
      svg.appendChild(flap);

      const crease = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      crease.setAttribute('class', 'fold-crease-line');
      crease.setAttribute('x1', '92');
      crease.setAttribute('y1', '0');
      crease.setAttribute('x2', '0');
      crease.setAttribute('y2', '70');
      svg.appendChild(crease);

      foldBtn.appendChild(svg);
      foldBtn.appendChild(el('span', 'fold-corner-label', '30 bp buffer'));
      foldBtn.addEventListener('click', vm.onToggleFold);
      body.appendChild(foldBtn);
    }
  }

  sheet.appendChild(body);

  // Twin-notch perforation + flat full-width Reviewer Slip band (no card-in-card!)
  if (vm.slipOpen) {
    const perf = el('div', 'perforation-band');
    perf.setAttribute('aria-hidden', 'true');
    perf.appendChild(el('span', 'slip-cutout is-left'));
    perf.appendChild(el('span', 'perforation-rule'));
    perf.appendChild(el('span', 'slip-cutout is-right'));
    sheet.appendChild(perf);

    const slip = el('div', 'reviewer-slip-band');
    slip.setAttribute('aria-label', 'Reviewer copy slip preview');
    slip.appendChild(el('p', 'slip-caption', 'Route and block only'));
    slip.appendChild(el('p', 'slip-line', 'BNB Chain · ppUSDT to BNB'));
    slip.appendChild(el('p', 'slip-line', `Block ${vm.snapshot.blockNumber.toString()}`));
    slip.appendChild(el('p', 'slip-excluded', 'Amount excluded from this copy'));
    sheet.appendChild(slip);
  }

  mount.appendChild(sheet);
}
