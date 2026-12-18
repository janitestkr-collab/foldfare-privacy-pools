import { IDLE_WIPE_MS } from './constants.ts';

export interface OperationTicket {
  readonly gen: number;
  readonly opId: number;
  readonly wipeGen: number;
  readonly signal: AbortSignal;
  isCurrent(): boolean;
}

export interface WipeHooks {
  readonly onTerminateWorker: () => void;
  readonly onResetStateAndDom: () => void;
}

export class SessionLifecycle {
  private generation = 0;
  private wipeGeneration = 0;
  private nextOpId = 0;
  private readonly controllers = new Map<string, AbortController>();
  private readonly sensitiveBuffers = new Set<Uint8Array>();
  private readonly objectUrls = new Set<string>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private hooks: WipeHooks;
  private idleMs: number;

  constructor(hooks: WipeHooks, idleMs: number = IDLE_WIPE_MS) {
    this.hooks = hooks;
    this.idleMs = idleMs;
  }

  getGeneration(): number {
    return this.generation;
  }

  getWipeGeneration(): number {
    return this.wipeGeneration;
  }

  activeOperationCount(): number {
    return this.controllers.size;
  }

  trackedBufferCount(): number {
    return this.sensitiveBuffers.size;
  }

  trackedObjectUrlCount(): number {
    return this.objectUrls.size;
  }

  beginOperation(channel: string): OperationTicket {
    const prev = this.controllers.get(channel);
    if (prev) {
      prev.abort(new DOMException('Superseded', 'AbortError'));
      this.controllers.delete(channel);
    }
    const controller = new AbortController();
    this.controllers.set(channel, controller);
    this.generation += 1;
    this.nextOpId += 1;
    const gen = this.generation;
    const opId = this.nextOpId;
    const wipeGen = this.wipeGeneration;
    const latestForChannel = controller;
    return {
      gen,
      opId,
      wipeGen,
      signal: controller.signal,
      isCurrent: () =>
        !controller.signal.aborted &&
        this.controllers.get(channel) === latestForChannel &&
        this.wipeGeneration === wipeGen,
    };
  }

  cancelOperation(channel: string): void {
    const prev = this.controllers.get(channel);
    if (prev) {
      prev.abort(new DOMException('Cancelled', 'AbortError'));
      this.controllers.delete(channel);
    }
    this.generation += 1;
  }

  endOperation(channel: string, signal: AbortSignal): void {
    const active = this.controllers.get(channel);
    if (active && active.signal === signal) {
      this.controllers.delete(channel);
    }
  }

  registerSensitiveBuffer(buf: Uint8Array): void {
    this.sensitiveBuffers.add(buf);
  }

  registerObjectUrl(url: string): void {
    this.objectUrls.add(url);
  }

  scheduleTimer(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    const capturedGen = this.generation;
    const id = setTimeout(() => {
      this.timers.delete(id);
      if (this.generation !== capturedGen) return;
      fn();
    }, ms);
    this.timers.add(id);
    return id;
  }

  touchActivity(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
    }
    this.idleTimer = setTimeout(() => {
      this.wipeAll();
    }, this.idleMs);
  }

  stopIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  wipeAll(): void {
    // 1. Increment generation and wipeGeneration so any late async/Worker event is discarded
    this.generation += 1;
    this.wipeGeneration += 1;

    // 2. Abort all active network/proof/export operations
    for (const controller of this.controllers.values()) {
      controller.abort(new DOMException('Session cleared', 'AbortError'));
    }
    this.controllers.clear();

    // 3. Clear all scheduled timers and idle timer
    this.stopIdleTimer();
    for (const t of this.timers) {
      clearTimeout(t);
    }
    this.timers.clear();

    // 4. Zero out every tracked mutable Uint8Array
    for (const buf of this.sensitiveBuffers) {
      buf.fill(0);
    }
    this.sensitiveBuffers.clear();

    // 5. Terminate Worker
    this.hooks.onTerminateWorker();

    // 6. Revoke all created object URLs
    for (const url of this.objectUrls) {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore already revoked
        }
      }
    }
    this.objectUrls.clear();

    // 7. Clear state, DOM, inputs, selects, ARIA, proof & verifier nodes
    this.hooks.onResetStateAndDom();
  }
}
