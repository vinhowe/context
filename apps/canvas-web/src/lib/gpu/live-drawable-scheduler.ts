/** Per-widget scheduling tier when the host canvas is not globally yielded. */
export type DrawableActivityTier = "active" | "background" | "paused";

export interface LiveDrawableSchedulerClock {
  requestFrame?: ((cb: () => void) => number) | undefined;
  cancelFrame?: ((id: number) => void) | undefined;
  setTimer?: ((cb: () => void, ms: number) => ReturnType<typeof setTimeout>) | undefined;
  clearTimer?: ((id: ReturnType<typeof setTimeout>) => void) | undefined;
  now?: (() => number) | undefined;
}

export interface LiveDrawableSchedulerOptions {
  /** Target update interval per background widget in milliseconds (default: 250ms = 4 Hz). */
  backgroundIntervalMs?: number | undefined;
  /** Minimum delay between staggered background wake slots in milliseconds (default: 50ms). */
  minStaggerMs?: number | undefined;
  /** Grace period after first upload before a newly mounted widget enters background pacing (default: 600ms). */
  bootGraceMs?: number | undefined;
  /** Safety timeout to re-suspend a pulsing background widget if no paint fires (default: 500ms). */
  pulseTimeoutMs?: number | undefined;
  /** Quiet delay before un-hiding drawables when leaving `yielded` so rapid gesture pauses never flap `content-visibility` (default: 80ms). */
  unyieldDebounceMs?: number | undefined;
  /** Called once a waking element has had 2 rAFs to paint and is ready for `requestPaint()` + GPU upload. */
  onRequestPaint: (nodeId: string) => void;
  clock?: LiveDrawableSchedulerClock | undefined;
}

const DEFAULT_BACKGROUND_INTERVAL_MS = 250;
const DEFAULT_MIN_STAGGER_MS = 50;
const DEFAULT_BOOT_GRACE_MS = 1200;
const DEFAULT_PULSE_TIMEOUT_MS = 500;
const DEFAULT_UNYIELD_DEBOUNCE_MS = 80;
/** Paint-rate detector: widgets with >=3 non-pulsed paints within 1s are classified as animated; static widgets stay visible at 0 cost. */
const ANIMATED_WINDOW_MS = 1000;
const ANIMATED_MIN_PAINTS = 3;
/**
 * Blink commits `content-visibility: hidden -> ""` during the frame AFTER the first rAF, and child
 * WebGL2/WebGPU iframes paint on the following frame. Holding uploads for 2 host rAFs guarantees zero
 * transparent `[0, 0, 0, 0]` captures on wake.
 */
const WAKE_RAF_COUNT = 2;

interface ScheduledDrawable {
  readonly nodeId: string;
  readonly element: HTMLElement;
  tier: DrawableActivityTier;
  hasTexture: boolean;
  booted: boolean;
  animated: boolean;
  paintWindowStartMs: number;
  paintWindowCount: number;
  lastPaintMs: number;
  suspended: boolean;
  awaitingWakeFrame: boolean;
  pulsing: boolean;
  needsRefresh: boolean;
  wakeRafId: number | null;
  bootTimerId: ReturnType<typeof setTimeout> | null;
  pulseTimerId: ReturnType<typeof setTimeout> | null;
}

interface ResolvedClock {
  requestFrame: (cb: () => void) => number;
  cancelFrame: (id: number) => void;
  setTimer: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer: (id: ReturnType<typeof setTimeout>) => void;
  now: () => number;
}

const DEFAULT_CLOCK: ResolvedClock = {
  requestFrame: (cb) => globalThis.requestAnimationFrame(cb),
  cancelFrame: (id) => globalThis.cancelAnimationFrame(id),
  setTimer: (cb, ms) => globalThis.setTimeout(cb, ms),
  clearTimer: (id) => globalThis.clearTimeout(id),
  now: () => globalThis.performance.now(),
};

function resolveClock(clock?: LiveDrawableSchedulerClock): ResolvedClock {
  if (!clock) return DEFAULT_CLOCK;
  return {
    requestFrame: clock.requestFrame ?? DEFAULT_CLOCK.requestFrame,
    cancelFrame: clock.cancelFrame ?? DEFAULT_CLOCK.cancelFrame,
    setTimer: clock.setTimer ?? DEFAULT_CLOCK.setTimer,
    clearTimer: clock.clearTimer ?? DEFAULT_CLOCK.clearTimer,
    now: clock.now ?? DEFAULT_CLOCK.now,
  };
}

function shouldSuspendInBackground(entry: ScheduledDrawable): boolean {
  return entry.animated && entry.tier === "background" && entry.booted && entry.hasTexture && !entry.pulsing;
}

function shouldSuspendOnYield(entry: ScheduledDrawable): boolean {
  return entry.hasTexture && (entry.animated || !entry.booted);
}

function setElementHidden(element: HTMLElement, hidden: boolean): void {
  const style = (element as { style?: CSSStyleDeclaration }).style;
  if (!style) return;
  const next = hidden ? "hidden" : "";
  if (style.contentVisibility !== next) style.contentVisibility = next;
}

/**
 * 3-state Viz-style native scheduler for live `<div drawable><iframe>` elements inside `<canvas content="drawable">`.
 *
 * - `"active"` (hovered, focused, selected, or interacting): continuous 60fps (`content-visibility: ""`).
 * - `"background"` (visible idle widget): native `content-visibility: hidden` <-> `""` round-robin staggered pacing
 *   (~4 Hz per widget, at most 1 background widget awake at a time) so idle 3D demos stay alive at a fraction of GPU cost.
 * - `yielded` (pan/zoom, ink drawing, pointer drag, or inactive tab): every live drawable is suspended via
 *   `content-visibility: hidden` (0 Blink `BeginFrame`, 0 WebGL2/WebGPU ticks, 0 texture uploads).
 *
 * Protects latched GPU textures from blank frames by blocking uploads while suspended and holding 1 rAF on wake so
 * WebGPU and WebGL2 swapchains redraw before `drawElementImageToTexture` captures them.
 */
export class LiveDrawableScheduler {
  private readonly entries = new Map<string, ScheduledDrawable>();
  private readonly bgIntervalMs: number;
  private readonly minStaggerMs: number;
  private readonly bootGraceMs: number;
  private readonly pulseTimeoutMs: number;
  private readonly unyieldDebounceMs: number;
  private readonly onRequestPaint: (nodeId: string) => void;
  private readonly clock: ResolvedClock;
  private yielded = false;
  private unyieldTimerId: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private paceTimerId: ReturnType<typeof setTimeout> | null = null;
  private paceCount = 0;
  private paceCursor = 0;

  constructor(opts: LiveDrawableSchedulerOptions) {
    this.bgIntervalMs = Math.max(50, opts.backgroundIntervalMs ?? DEFAULT_BACKGROUND_INTERVAL_MS);
    this.minStaggerMs = Math.max(16, opts.minStaggerMs ?? DEFAULT_MIN_STAGGER_MS);
    this.bootGraceMs = Math.max(0, opts.bootGraceMs ?? DEFAULT_BOOT_GRACE_MS);
    this.pulseTimeoutMs = Math.max(32, opts.pulseTimeoutMs ?? DEFAULT_PULSE_TIMEOUT_MS);
    this.unyieldDebounceMs = Math.max(0, opts.unyieldDebounceMs ?? DEFAULT_UNYIELD_DEBOUNCE_MS);
    this.onRequestPaint = opts.onRequestPaint;
    this.clock = resolveClock(opts.clock);
  }

  register(nodeId: string, element: HTMLElement, tier: DrawableActivityTier = "background"): void {
    if (this.disposed) return;
    const prev = this.entries.get(nodeId);
    if (prev) {
      if (prev.element === element) {
        this.setTier(nodeId, tier);
        return;
      }
      this.unregister(nodeId, prev.element);
    }
    const entry: ScheduledDrawable = {
      nodeId,
      element,
      tier,
      hasTexture: false,
      booted: false,
      animated: false,
      paintWindowStartMs: Number.NEGATIVE_INFINITY,
      paintWindowCount: 0,
      lastPaintMs: Number.NEGATIVE_INFINITY,
      suspended: false,
      awaitingWakeFrame: false,
      pulsing: false,
      needsRefresh: false,
      wakeRafId: null,
      bootTimerId: null,
      pulseTimerId: null,
    };
    this.entries.set(nodeId, entry);
    setElementHidden(element, false);
  }

  unregister(nodeId: string, element: HTMLElement): void {
    const entry = this.entries.get(nodeId);
    if (!entry || entry.element !== element) return;
    this.clearEntryTimers(entry);
    setElementHidden(entry.element, false);
    this.entries.delete(nodeId);
    this.reconcilePacing();
  }

  canUpload(nodeId: string): boolean {
    if (this.yielded) return false;
    const entry = this.entries.get(nodeId);
    return !entry || (!entry.suspended && !entry.awaitingWakeFrame);
  }

  isBackgroundBooted(nodeId: string): boolean {
    const entry = this.entries.get(nodeId);
    return Boolean(entry && entry.booted && entry.tier === "background");
  }

  setTier(nodeId: string, tier: DrawableActivityTier): void {
    const entry = this.entries.get(nodeId);
    if (this.disposed || !entry || entry.tier === tier) return;
    entry.tier = tier;
    if (tier === "paused") {
      if (entry.hasTexture) this.suspendEntry(entry);
      this.reconcilePacing();
      return;
    }
    if (this.yielded) return;
    if (tier === "active") this.promoteEntryActive(entry);
    else this.demoteEntryBackground(entry);
    this.reconcilePacing();
  }

  private promoteEntryActive(entry: ScheduledDrawable): void {
    this.clearPulseTimer(entry);
    entry.pulsing = false;
    if (entry.suspended) this.wakeEntry(entry, false);
  }

  private demoteEntryBackground(entry: ScheduledDrawable): void {
    if (this.clock.now() - entry.lastPaintMs > ANIMATED_WINDOW_MS) {
      entry.animated = false;
      entry.paintWindowCount = 0;
    }
    if (shouldSuspendInBackground(entry)) this.suspendEntry(entry);
    else if (entry.suspended) this.wakeEntry(entry, false);
  }

  setYielded(yielded: boolean): void {
    if (this.disposed) return;
    if (yielded) {
      this.enterYielded();
      return;
    }
    if (!this.yielded || this.unyieldTimerId !== null) return;
    if (this.unyieldDebounceMs === 0) {
      this.finishUnyield();
      return;
    }
    this.unyieldTimerId = this.clock.setTimer(() => {
      this.unyieldTimerId = null;
      this.finishUnyield();
    }, this.unyieldDebounceMs);
  }

  private enterYielded(): void {
    this.clearUnyieldTimer();
    if (this.yielded) return;
    this.yielded = true;
    this.stopPacing();
    for (const entry of this.entries.values()) {
      if (shouldSuspendOnYield(entry)) this.suspendEntry(entry);
    }
  }

  private finishUnyield(): void {
    if (this.disposed || !this.yielded) return;
    this.yielded = false;
    for (const entry of this.entries.values()) this.resumeAfterYield(entry);
    this.reconcilePacing();
  }

  private resumeAfterYield(entry: ScheduledDrawable): void {
    if (!entry.suspended || entry.tier === "paused") return;
    // Wake active, unbooted, or static entries immediately; animated background entries resume staggered 1-by-1.
    if (entry.tier === "active" || !entry.booted || !entry.hasTexture || !entry.animated) {
      this.wakeEntry(entry, false);
    }
  }

  private clearUnyieldTimer(): void {
    if (this.unyieldTimerId === null) return;
    this.clock.clearTimer(this.unyieldTimerId);
    this.unyieldTimerId = null;
  }

  private recordVisiblePaint(entry: ScheduledDrawable): void {
    const nowMs = this.clock.now();
    if (nowMs - entry.paintWindowStartMs > ANIMATED_WINDOW_MS) {
      entry.paintWindowStartMs = nowMs;
      entry.paintWindowCount = 1;
    } else {
      entry.paintWindowCount += 1;
    }
    entry.lastPaintMs = nowMs;
    if (entry.paintWindowCount >= ANIMATED_MIN_PAINTS) entry.animated = true;
  }

  noteUploaded(nodeId: string): void {
    const entry = this.entries.get(nodeId);
    if (this.disposed || !entry) return;
    entry.hasTexture = true;
    entry.needsRefresh = false;
    if (!entry.booted && entry.bootTimerId === null) this.armBootGrace(entry);
    if (entry.tier === "paused") {
      this.suspendEntry(entry);
      return;
    }
    if (this.yielded) {
      if (shouldSuspendOnYield(entry)) this.suspendEntry(entry);
      return;
    }
    if (entry.pulsing) {
      this.finishPulseUpload(entry);
      return;
    }
    this.recordVisiblePaint(entry);
    if (shouldSuspendInBackground(entry)) {
      this.suspendEntry(entry);
      this.reconcilePacing();
    }
  }

  private finishPulseUpload(entry: ScheduledDrawable): void {
    this.clearPulseTimer(entry);
    entry.pulsing = false;
    if (shouldSuspendInBackground(entry)) this.suspendEntry(entry);
  }

  noteNeedsRefresh(nodeId: string, urgent: boolean): void {
    const entry = this.entries.get(nodeId);
    if (this.disposed || !entry) return;
    entry.needsRefresh = true;
    if (urgent && !this.yielded && entry.suspended && entry.tier === "background" && !entry.pulsing) {
      this.wakeEntry(entry, true);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearUnyieldTimer();
    this.stopPacing();
    for (const entry of this.entries.values()) {
      this.clearEntryTimers(entry);
      setElementHidden(entry.element, false);
    }
    this.entries.clear();
  }

  private armBootGrace(entry: ScheduledDrawable): void {
    const finishBoot = (): void => {
      entry.bootTimerId = null;
      if (this.disposed || this.entries.get(entry.nodeId) !== entry) return;
      entry.booted = true;
      if (!this.yielded && shouldSuspendInBackground(entry)) this.suspendEntry(entry);
      this.reconcilePacing();
    };
    if (this.bootGraceMs === 0) finishBoot();
    else entry.bootTimerId = this.clock.setTimer(finishBoot, this.bootGraceMs);
  }

  private suspendEntry(entry: ScheduledDrawable): void {
    this.clearWakeRaf(entry);
    this.clearPulseTimer(entry);
    entry.pulsing = false;
    entry.awaitingWakeFrame = false;
    entry.suspended = true;
    setElementHidden(entry.element, true);
  }

  private wakeEntry(entry: ScheduledDrawable, asPulse: boolean): void {
    this.clearWakeRaf(entry);
    this.clearPulseTimer(entry);
    entry.suspended = false;
    entry.pulsing = asPulse;
    setElementHidden(entry.element, false);

    if (!entry.hasTexture) {
      entry.awaitingWakeFrame = false;
      this.onRequestPaint(entry.nodeId);
    } else {
      entry.awaitingWakeFrame = true;
      this.scheduleWakeFrames(entry, WAKE_RAF_COUNT);
    }

    if (asPulse) {
      entry.pulseTimerId = this.clock.setTimer(() => {
        entry.pulseTimerId = null;
        if (this.disposed || this.yielded || !entry.pulsing) return;
        entry.pulsing = false;
        if (entry.tier === "background" && entry.booted) this.suspendEntry(entry);
      }, this.pulseTimeoutMs);
    }
  }

  private scheduleWakeFrames(entry: ScheduledDrawable, remaining: number): void {
    entry.wakeRafId = this.clock.requestFrame(() => {
      entry.wakeRafId = null;
      if (this.disposed || this.yielded || entry.suspended) return;
      if (remaining > 1) {
        this.scheduleWakeFrames(entry, remaining - 1);
        return;
      }
      entry.awaitingWakeFrame = false;
      this.onRequestPaint(entry.nodeId);
    });
  }

  private collectPacedBackgroundEntries(): ScheduledDrawable[] {
    const out: ScheduledDrawable[] = [];
    for (const entry of this.entries.values()) {
      if (entry.animated && entry.tier === "background" && entry.booted && entry.hasTexture) out.push(entry);
    }
    return out;
  }

  private reconcilePacing(): void {
    if (this.disposed || this.yielded) {
      this.stopPacing();
      return;
    }
    const bg = this.collectPacedBackgroundEntries();
    if (bg.length === 0) {
      this.stopPacing();
      return;
    }
    if (this.paceTimerId === null || this.paceCount !== bg.length) {
      this.stopPacing();
      this.scheduleNextPaceSlot(bg.length);
    }
  }

  private scheduleNextPaceSlot(count: number): void {
    this.paceCount = count;
    const slotMs = Math.max(this.minStaggerMs, Math.round(this.bgIntervalMs / Math.max(1, count)));
    this.paceTimerId = this.clock.setTimer(() => {
      this.paceTimerId = null;
      this.runPaceSlot();
    }, slotMs);
  }

  private pickNextPaceCandidate(bg: readonly ScheduledDrawable[]): ScheduledDrawable | null {
    let fallback: { entry: ScheduledDrawable; idx: number } | null = null;
    for (let i = 0; i < bg.length; i++) {
      const idx = (this.paceCursor + i) % bg.length;
      const candidate = bg[idx];
      if (!candidate?.suspended || candidate.pulsing) continue;
      if (candidate.needsRefresh) {
        this.paceCursor = (idx + 1) % bg.length;
        return candidate;
      }
      fallback ??= { entry: candidate, idx };
    }
    if (!fallback) return null;
    this.paceCursor = (fallback.idx + 1) % bg.length;
    return fallback.entry;
  }

  private runPaceSlot(): void {
    if (this.disposed || this.yielded) return;
    const bg = this.collectPacedBackgroundEntries();
    if (bg.length === 0) return;
    const target = this.pickNextPaceCandidate(bg);
    if (target) this.wakeEntry(target, true);
    this.scheduleNextPaceSlot(bg.length);
  }

  private stopPacing(): void {
    this.paceCount = 0;
    if (this.paceTimerId === null) return;
    this.clock.clearTimer(this.paceTimerId);
    this.paceTimerId = null;
  }

  private clearWakeRaf(entry: ScheduledDrawable): void {
    if (entry.wakeRafId === null) return;
    this.clock.cancelFrame(entry.wakeRafId);
    entry.wakeRafId = null;
  }

  private clearPulseTimer(entry: ScheduledDrawable): void {
    if (entry.pulseTimerId === null) return;
    this.clock.clearTimer(entry.pulseTimerId);
    entry.pulseTimerId = null;
  }

  private clearEntryTimers(entry: ScheduledDrawable): void {
    this.clearWakeRaf(entry);
    this.clearPulseTimer(entry);
    if (entry.bootTimerId !== null) {
      this.clock.clearTimer(entry.bootTimerId);
      entry.bootTimerId = null;
    }
  }
}
