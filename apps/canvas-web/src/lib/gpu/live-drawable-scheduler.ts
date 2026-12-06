/** Per-widget scheduling tier when the host canvas is not globally yielded. */
export type DrawableActivityTier = "active" | "background" | "paused";

type TimerId = ReturnType<typeof setTimeout>;

export interface LiveDrawableSchedulerClock {
  requestFrame?: ((cb: () => void) => number) | undefined;
  cancelFrame?: ((id: number) => void) | undefined;
  setTimer?: ((cb: () => void, ms: number) => TimerId) | undefined;
  clearTimer?: ((id: TimerId) => void) | undefined;
  now?: (() => number) | undefined;
}

export interface LiveDrawableSchedulerOptions {
  /** Target update interval per background widget in milliseconds (default: 250ms = 4 Hz). */
  backgroundIntervalMs?: number | undefined;
  /** Minimum delay between staggered background wake slots in milliseconds (default: 50ms). */
  minStaggerMs?: number | undefined;
  /** Grace period after first upload before a newly mounted widget enters background pacing (default: 1200ms). */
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

type DrawableLifecycle =
  | { kind: "visible" }
  | { kind: "suspended" }
  | { kind: "waking"; remainingRafs: number; rafId: number | null; asPulse: boolean; pulseTimerId: TimerId | null }
  | { kind: "pulsing"; pulseTimerId: TimerId | null };

type BootPhase = { kind: "unbooted" } | { kind: "grace"; timerId: TimerId } | { kind: "booted" };

type YieldPhase =
  { kind: "active" } | { kind: "yielded" } | { kind: "unyielding"; timerId: TimerId } | { kind: "disposed" };

interface ScheduledDrawable {
  readonly nodeId: string;
  readonly element: HTMLElement;
  tier: DrawableActivityTier;
  hasTexture: boolean;
  boot: BootPhase;
  animated: boolean;
  paintWindowStartMs: number;
  paintWindowCount: number;
  lastPaintMs: number;
  lifecycle: DrawableLifecycle;
  needsRefresh: boolean;
}

interface ResolvedClock {
  requestFrame: (cb: () => void) => number;
  cancelFrame: (id: number) => void;
  setTimer: (cb: () => void, ms: number) => TimerId;
  clearTimer: (id: TimerId) => void;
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

function isEntryPulsing(lifecycle: DrawableLifecycle): boolean {
  return lifecycle.kind === "pulsing" || (lifecycle.kind === "waking" && lifecycle.asPulse);
}

function shouldSuspendInBackground(entry: ScheduledDrawable): boolean {
  return (
    entry.animated &&
    entry.tier === "background" &&
    entry.boot.kind === "booted" &&
    entry.hasTexture &&
    !isEntryPulsing(entry.lifecycle)
  );
}

function shouldSuspendOnYield(entry: ScheduledDrawable): boolean {
  return entry.hasTexture && (entry.animated || entry.boot.kind !== "booted");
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
 * Protects latched GPU textures from blank frames by blocking uploads while suspended/waking and holding 2 host rAFs
 * on wake so WebGPU and WebGL2 swapchains redraw before `drawElementImageToTexture` captures them.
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
  private yieldPhase: YieldPhase = { kind: "active" };
  private paceTimerId: TimerId | null = null;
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
    if (this.yieldPhase.kind === "disposed") return;
    const prev = this.entries.get(nodeId);
    if (prev) {
      if (prev.element === element) {
        this.setTier(nodeId, tier);
        return;
      }
      this.unregister(nodeId, prev.element);
    }
    this.entries.set(nodeId, {
      nodeId,
      element,
      tier,
      hasTexture: false,
      boot: { kind: "unbooted" },
      animated: false,
      paintWindowStartMs: Number.NEGATIVE_INFINITY,
      paintWindowCount: 0,
      lastPaintMs: Number.NEGATIVE_INFINITY,
      lifecycle: { kind: "visible" },
      needsRefresh: false,
    });
    setElementHidden(element, false);
  }

  unregister(nodeId: string, element: HTMLElement): void {
    const entry = this.entries.get(nodeId);
    if (!entry || entry.element !== element) return;
    this.clearBootTimer(entry);
    this.transitionEntry(entry, { kind: "visible" });
    this.entries.delete(nodeId);
    this.reconcilePacing();
  }

  canUpload(nodeId: string): boolean {
    if (this.yieldPhase.kind !== "active") return false;
    const entry = this.entries.get(nodeId);
    return !entry || entry.lifecycle.kind === "visible" || entry.lifecycle.kind === "pulsing";
  }

  isBackgroundBooted(nodeId: string): boolean {
    const entry = this.entries.get(nodeId);
    return entry?.boot.kind === "booted" && entry.tier === "background";
  }

  setTier(nodeId: string, tier: DrawableActivityTier): void {
    const entry = this.entries.get(nodeId);
    if (this.yieldPhase.kind === "disposed" || !entry || entry.tier === tier) return;
    entry.tier = tier;
    if (tier === "paused") {
      if (entry.hasTexture) this.transitionEntry(entry, { kind: "suspended" });
      this.reconcilePacing();
      return;
    }
    if (this.yieldPhase.kind !== "active") return;
    if (tier === "active") this.promoteEntryActive(entry);
    else this.demoteEntryBackground(entry);
    this.reconcilePacing();
  }

  setYielded(yielded: boolean): void {
    if (this.yieldPhase.kind === "disposed") return;
    if (yielded) {
      this.enterYielded();
      return;
    }
    if (this.yieldPhase.kind !== "yielded") return;
    if (this.unyieldDebounceMs === 0) {
      this.finishUnyield();
      return;
    }
    let timerId: TimerId | null = null;
    timerId = this.clock.setTimer(() => {
      if (this.yieldPhase.kind !== "unyielding" || this.yieldPhase.timerId !== timerId) return;
      this.finishUnyield();
    }, this.unyieldDebounceMs);
    this.transitionYield({ kind: "unyielding", timerId });
  }

  noteUploaded(nodeId: string): void {
    const entry = this.entries.get(nodeId);
    if (this.yieldPhase.kind === "disposed" || !entry) return;
    entry.hasTexture = true;
    entry.needsRefresh = false;
    if (entry.boot.kind === "unbooted") this.armBootGrace(entry);
    if (entry.tier === "paused") {
      this.transitionEntry(entry, { kind: "suspended" });
      return;
    }
    if (this.yieldPhase.kind !== "active") {
      if (shouldSuspendOnYield(entry)) this.transitionEntry(entry, { kind: "suspended" });
      return;
    }
    if (isEntryPulsing(entry.lifecycle)) {
      this.transitionEntry(entry, { kind: "visible" });
      if (shouldSuspendInBackground(entry)) this.transitionEntry(entry, { kind: "suspended" });
      return;
    }
    this.recordVisiblePaint(entry);
    if (shouldSuspendInBackground(entry)) {
      this.transitionEntry(entry, { kind: "suspended" });
      this.reconcilePacing();
    }
  }

  noteNeedsRefresh(nodeId: string, urgent: boolean): void {
    const entry = this.entries.get(nodeId);
    if (this.yieldPhase.kind === "disposed" || !entry) return;
    entry.needsRefresh = true;
    if (
      urgent &&
      this.yieldPhase.kind === "active" &&
      entry.lifecycle.kind === "suspended" &&
      entry.tier === "background"
    ) {
      this.wakeEntry(entry, true);
    }
  }

  dispose(): void {
    if (!this.transitionYield({ kind: "disposed" })) return;
    for (const entry of this.entries.values()) {
      this.clearBootTimer(entry);
      this.transitionEntry(entry, { kind: "visible" });
    }
    this.entries.clear();
  }

  private transitionYield(next: YieldPhase): boolean {
    if (this.yieldPhase.kind === "disposed") {
      if (next.kind === "unyielding") this.clock.clearTimer(next.timerId);
      return false;
    }
    const prev = this.yieldPhase;
    this.yieldPhase = next;
    if (prev.kind === "unyielding") this.clock.clearTimer(prev.timerId);
    if (next.kind === "yielded" || next.kind === "disposed") this.stopPacing();
    return true;
  }

  private transitionEntry(entry: ScheduledDrawable, next: DrawableLifecycle, preservePulseTimer = false): void {
    const prev = entry.lifecycle;
    if (prev.kind === "waking") {
      if (prev.rafId !== null) this.clock.cancelFrame(prev.rafId);
      if (!preservePulseTimer && prev.pulseTimerId !== null) this.clock.clearTimer(prev.pulseTimerId);
    } else if (prev.kind === "pulsing") {
      if (!preservePulseTimer && prev.pulseTimerId !== null) this.clock.clearTimer(prev.pulseTimerId);
    }
    entry.lifecycle = next;
    setElementHidden(entry.element, next.kind === "suspended");
  }

  private promoteEntryActive(entry: ScheduledDrawable): void {
    if (entry.lifecycle.kind === "suspended") {
      this.wakeEntry(entry, false);
    } else if (entry.lifecycle.kind === "waking") {
      if (entry.lifecycle.pulseTimerId !== null) this.clock.clearTimer(entry.lifecycle.pulseTimerId);
      entry.lifecycle.asPulse = false;
      entry.lifecycle.pulseTimerId = null;
    } else if (entry.lifecycle.kind === "pulsing") {
      this.transitionEntry(entry, { kind: "visible" });
    }
  }

  private demoteEntryBackground(entry: ScheduledDrawable): void {
    if (this.clock.now() - entry.lastPaintMs > ANIMATED_WINDOW_MS) {
      entry.animated = false;
      entry.paintWindowCount = 0;
    }
    if (shouldSuspendInBackground(entry)) this.transitionEntry(entry, { kind: "suspended" });
    else if (entry.lifecycle.kind === "suspended") this.wakeEntry(entry, false);
  }

  private enterYielded(): void {
    const alreadyYielded = this.yieldPhase.kind === "yielded" || this.yieldPhase.kind === "unyielding";
    if (!this.transitionYield({ kind: "yielded" }) || alreadyYielded) return;
    for (const entry of this.entries.values()) {
      if (shouldSuspendOnYield(entry)) this.transitionEntry(entry, { kind: "suspended" });
    }
  }

  private finishUnyield(): void {
    if (this.yieldPhase.kind !== "yielded" && this.yieldPhase.kind !== "unyielding") return;
    this.yieldPhase = { kind: "active" };
    for (const entry of this.entries.values()) this.resumeAfterYield(entry);
    this.reconcilePacing();
  }

  private resumeAfterYield(entry: ScheduledDrawable): void {
    if (entry.lifecycle.kind !== "suspended" || entry.tier === "paused") return;
    // Wake active, unbooted, or static entries immediately; animated background entries resume staggered 1-by-1.
    if (entry.tier === "active" || entry.boot.kind !== "booted" || !entry.hasTexture || !entry.animated) {
      this.wakeEntry(entry, false);
    }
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

  private armBootGrace(entry: ScheduledDrawable): void {
    const finishBoot = (): void => {
      entry.boot = { kind: "booted" };
      if (this.yieldPhase.kind === "disposed" || this.entries.get(entry.nodeId) !== entry) return;
      if (this.yieldPhase.kind === "active" && shouldSuspendInBackground(entry)) {
        this.transitionEntry(entry, { kind: "suspended" });
      }
      this.reconcilePacing();
    };
    if (this.bootGraceMs === 0) {
      finishBoot();
      return;
    }
    const timerId = this.clock.setTimer(finishBoot, this.bootGraceMs);
    entry.boot = { kind: "grace", timerId };
  }

  private clearBootTimer(entry: ScheduledDrawable): void {
    if (entry.boot.kind !== "grace") return;
    this.clock.clearTimer(entry.boot.timerId);
    entry.boot = { kind: "unbooted" };
  }

  private armPulseTimeout(entry: ScheduledDrawable): TimerId {
    let timerId: TimerId | null = null;
    timerId = this.clock.setTimer(() => {
      if (this.yieldPhase.kind !== "active" || this.entries.get(entry.nodeId) !== entry) return;
      const lc = entry.lifecycle;
      const matches =
        (lc.kind === "pulsing" && lc.pulseTimerId === timerId) ||
        (lc.kind === "waking" && lc.asPulse && lc.pulseTimerId === timerId);
      if (!matches) return;
      lc.pulseTimerId = null;
      const next: DrawableLifecycle =
        entry.tier === "background" && entry.boot.kind === "booted" ? { kind: "suspended" } : { kind: "visible" };
      this.transitionEntry(entry, next);
    }, this.pulseTimeoutMs);
    return timerId;
  }

  private wakeEntry(entry: ScheduledDrawable, asPulse: boolean): void {
    const pulseTimerId = asPulse ? this.armPulseTimeout(entry) : null;
    if (!entry.hasTexture) {
      this.transitionEntry(entry, asPulse ? { kind: "pulsing", pulseTimerId } : { kind: "visible" });
      this.onRequestPaint(entry.nodeId);
      return;
    }
    const waking: Extract<DrawableLifecycle, { kind: "waking" }> = {
      kind: "waking",
      remainingRafs: WAKE_RAF_COUNT,
      rafId: null,
      asPulse,
      pulseTimerId,
    };
    this.transitionEntry(entry, waking);
    this.scheduleWakeFrame(entry, waking);
  }

  private scheduleWakeFrame(entry: ScheduledDrawable, waking: Extract<DrawableLifecycle, { kind: "waking" }>): void {
    waking.rafId = this.clock.requestFrame(() => {
      waking.rafId = null;
      if (this.yieldPhase.kind !== "active" || entry.lifecycle !== waking) return;
      if (waking.remainingRafs > 1) {
        waking.remainingRafs -= 1;
        this.scheduleWakeFrame(entry, waking);
        return;
      }
      const next: DrawableLifecycle = waking.asPulse
        ? { kind: "pulsing", pulseTimerId: waking.pulseTimerId }
        : { kind: "visible" };
      this.transitionEntry(entry, next, waking.asPulse);
      this.onRequestPaint(entry.nodeId);
    });
  }

  private collectPacedBackgroundEntries(): ScheduledDrawable[] {
    const out: ScheduledDrawable[] = [];
    for (const entry of this.entries.values()) {
      if (entry.animated && entry.tier === "background" && entry.boot.kind === "booted" && entry.hasTexture) {
        out.push(entry);
      }
    }
    return out;
  }

  private reconcilePacing(): void {
    if (this.yieldPhase.kind !== "active") {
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
      if (candidate?.lifecycle.kind !== "suspended") continue;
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
    if (this.yieldPhase.kind !== "active") return;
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
}
