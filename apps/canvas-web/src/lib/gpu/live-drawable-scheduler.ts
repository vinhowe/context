/** Per-widget scheduling tier when the host canvas is not globally yielded. */
export type DrawableActivityTier = "active" | "background";

export interface LiveDrawableSchedulerClock {
  requestFrame?: ((cb: () => void) => number) | undefined;
  cancelFrame?: ((id: number) => void) | undefined;
  setTimer?: ((cb: () => void, ms: number) => ReturnType<typeof setTimeout>) | undefined;
  clearTimer?: ((id: ReturnType<typeof setTimeout>) => void) | undefined;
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
}

function resolveClock(clock?: LiveDrawableSchedulerClock): ResolvedClock {
  return {
    requestFrame: clock?.requestFrame ?? ((cb) => globalThis.requestAnimationFrame(cb)),
    cancelFrame: clock?.cancelFrame ?? ((id) => globalThis.cancelAnimationFrame(id)),
    setTimer: clock?.setTimer ?? ((cb, ms) => globalThis.setTimeout(cb, ms)),
    clearTimer: clock?.clearTimer ?? ((id) => globalThis.clearTimeout(id)),
  };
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

  get isYielded(): boolean {
    return this.yielded;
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
    if (!entry) return true;
    return !entry.suspended && !entry.awaitingWakeFrame;
  }

  isSuspended(nodeId: string): boolean {
    return this.entries.get(nodeId)?.suspended ?? false;
  }

  setTier(nodeId: string, tier: DrawableActivityTier): void {
    const entry = this.entries.get(nodeId);
    if (this.disposed || !entry || entry.tier === tier) return;
    entry.tier = tier;
    if (this.yielded) return;
    if (tier === "active") {
      this.clearPulseTimer(entry);
      entry.pulsing = false;
      if (entry.suspended) this.wakeEntry(entry, false);
    } else if (entry.booted && entry.hasTexture && !entry.pulsing) {
      this.suspendEntry(entry);
    }
    this.reconcilePacing();
  }

  setYielded(yielded: boolean): void {
    if (this.disposed) return;
    if (yielded) {
      this.clearUnyieldTimer();
      if (this.yielded) return;
      this.yielded = true;
      this.stopPacing();
      for (const entry of this.entries.values()) {
        if (entry.hasTexture) this.suspendEntry(entry);
      }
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

  private finishUnyield(): void {
    if (this.disposed || !this.yielded) return;
    this.yielded = false;
    for (const entry of this.entries.values()) this.resumeAfterYield(entry);
    this.reconcilePacing();
  }

  private resumeAfterYield(entry: ScheduledDrawable): void {
    if (!entry.suspended) return;
    // Only wake active or unbooted entries immediately; background entries resume staggered 1-by-1 via pacing.
    if (entry.tier === "active" || !entry.booted || !entry.hasTexture) {
      this.wakeEntry(entry, false);
    }
  }

  private clearUnyieldTimer(): void {
    if (this.unyieldTimerId === null) return;
    this.clock.clearTimer(this.unyieldTimerId);
    this.unyieldTimerId = null;
  }

  noteUploaded(nodeId: string): void {
    const entry = this.entries.get(nodeId);
    if (this.disposed || !entry) return;
    entry.hasTexture = true;
    entry.needsRefresh = false;
    if (!entry.booted && entry.bootTimerId === null) this.armBootGrace(entry);
    if (this.yielded) {
      this.suspendEntry(entry);
      return;
    }
    if (entry.pulsing) {
      this.clearPulseTimer(entry);
      entry.pulsing = false;
      if (entry.tier === "background" && entry.booted) this.suspendEntry(entry);
    }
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
      if (!this.yielded && entry.tier === "background" && entry.hasTexture && !entry.pulsing) {
        this.suspendEntry(entry);
      }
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
      if (entry.tier === "background" && entry.booted && entry.hasTexture) out.push(entry);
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
    for (let i = 0; i < bg.length; i++) {
      const idx = (this.paceCursor + i) % bg.length;
      const candidate = bg[idx];
      if (candidate?.suspended && !candidate.pulsing && candidate.needsRefresh) {
        this.paceCursor = (idx + 1) % bg.length;
        return candidate;
      }
    }
    for (let i = 0; i < bg.length; i++) {
      const idx = (this.paceCursor + i) % bg.length;
      const candidate = bg[idx];
      if (candidate?.suspended && !candidate.pulsing) {
        this.paceCursor = (idx + 1) % bg.length;
        return candidate;
      }
    }
    return null;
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
