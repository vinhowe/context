import { observeDarkTheme } from "./dom-observers.ts";

interface LoopHooks {
  signal: AbortSignal;
  targetEl?: Element | undefined;
  isVisible?: (() => boolean) | undefined;
  isActive?: (() => boolean) | undefined;
  now?: (() => number) | undefined;
  input: {
    flushFrame: (nowMs: number) => boolean;
    hasPendingFrame: () => boolean;
  };
  onDirty: () => void;
  onWake?: ((scheduledAtMs: number, idleSleepMs: number) => void) | undefined;
  onStep: (dtSecs: number, isDark: boolean, frameStartMs?: number) => boolean;
}

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && Boolean(document.hidden);
}

function attachWakeListeners(targetEl: Element | undefined, wake: () => void): () => void {
  const visualViewport = window.visualViewport;
  const resizeObserver = targetEl && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => wake()) : null;
  if (resizeObserver && targetEl) resizeObserver.observe(targetEl);
  const onVisibility = (): void => {
    if (!isDocumentHidden()) wake();
  };
  window.addEventListener("resize", wake);
  visualViewport?.addEventListener("resize", wake);
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onVisibility);
  }
  return () => {
    resizeObserver?.disconnect();
    window.removeEventListener("resize", wake);
    visualViewport?.removeEventListener("resize", wake);
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", onVisibility);
    }
  };
}

/** Drive demand-driven canvas frames, stopping RAF whenever canvas, presence, and input springs settle. */
export function createCanvasRafLoop(hooks: LoopHooks): { start: () => void; stop: () => void; schedule: () => void } {
  const getNow = hooks.now ?? (() => performance.now());
  let rafId = 0;
  let started = false;
  let inTick = false;
  let lastTickMs = 0;
  let lastActivityMs = 0;
  const visible = (): boolean => {
    if (isDocumentHidden()) return false;
    if (hooks.isVisible) return hooks.isVisible();
    return hooks.isActive ? hooks.isActive() : true;
  };
  const canArm = (): boolean => started && !hooks.signal.aborted && rafId === 0 && !inTick && visible();
  const wake = (): void => {
    hooks.onDirty();
    schedule();
  };
  const darkTheme = observeDarkTheme(wake);
  const tick = (nowMs: number): void => {
    rafId = 0;
    if (!started || hooks.signal.aborted || !visible()) return;
    inTick = true;
    const tickStartMs = getNow();
    const dtSecs = lastTickMs > 0 ? Math.min(Math.max((nowMs - lastTickMs) / 1000, 0), 0.1) : 0;
    lastTickMs = nowMs;
    let keepGoing: boolean;
    try {
      if (hooks.input.flushFrame(nowMs)) hooks.onDirty();
      keepGoing = hooks.onStep(dtSecs, darkTheme.matches, tickStartMs);
    } finally {
      inTick = false;
    }
    lastActivityMs = getNow();
    if (canArm() && (keepGoing || hooks.input.hasPendingFrame())) rafId = requestAnimationFrame(tick);
  };
  const schedule = (): void => {
    if (!canArm()) return;
    const now = getNow();
    const idleSleepMs = lastActivityMs === 0 ? Number.POSITIVE_INFINITY : Math.max(0, now - lastActivityMs);
    hooks.onWake?.(now, idleSleepMs);
    lastTickMs = now;
    rafId = requestAnimationFrame(tick);
  };
  const detach = attachWakeListeners(hooks.targetEl, wake);
  return {
    start: () => {
      started = true;
      schedule();
    },
    stop: () => {
      started = false;
      if (rafId !== 0) cancelAnimationFrame(rafId);
      rafId = 0;
      darkTheme.dispose();
      detach();
    },
    schedule,
  };
}
