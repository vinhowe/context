interface LoopHooks {
  signal: AbortSignal;
  targetEl?: Element | undefined;
  isActive?: (() => boolean) | undefined;
  now?: (() => number) | undefined;
  input: {
    flushFrame: (nowMs: number) => boolean;
    hasPendingFrame: () => boolean;
  };
  onDirty: () => void;
  onWake?: ((scheduledAtMs: number, idleSleepMs: number) => void) | undefined;
  onStep: (dtSecs: number, isDark: boolean) => boolean;
}

/** Drive demand-driven canvas frames, stopping RAF whenever canvas, presence, and input springs settle. */
export function createCanvasRafLoop(hooks: LoopHooks): { start: () => void; stop: () => void; schedule: () => void } {
  const mediaDark = window.matchMedia("(prefers-color-scheme: dark)");
  const visualViewport = window.visualViewport;
  const getNow = hooks.now ?? (() => performance.now());
  let rafId = 0;
  let started = false;
  let lastTickMs = 0;
  let lastActivityMs = 0;
  const active = (): boolean => (hooks.isActive ? hooks.isActive() : true);
  const canArm = (): boolean => started && !hooks.signal.aborted && rafId === 0 && active();
  const tick = (nowMs: number): void => {
    rafId = 0;
    if (!started || hooks.signal.aborted || !active()) return;
    const dtSecs = lastTickMs > 0 ? Math.min(Math.max((nowMs - lastTickMs) / 1000, 0), 0.1) : 0;
    lastTickMs = nowMs;
    if (hooks.input.flushFrame(nowMs)) hooks.onDirty();
    const keepGoing = hooks.onStep(dtSecs, mediaDark.matches);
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
  const wake = (): void => {
    hooks.onDirty();
    schedule();
  };
  const resizeObserver =
    hooks.targetEl && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => wake()) : null;
  if (resizeObserver && hooks.targetEl) resizeObserver.observe(hooks.targetEl);
  mediaDark.addEventListener("change", wake);
  window.addEventListener("resize", wake);
  visualViewport?.addEventListener("resize", wake);
  return {
    start: () => {
      started = true;
      schedule();
    },
    stop: () => {
      started = false;
      if (rafId !== 0) cancelAnimationFrame(rafId);
      rafId = 0;
      resizeObserver?.disconnect();
      mediaDark.removeEventListener("change", wake);
      window.removeEventListener("resize", wake);
      visualViewport?.removeEventListener("resize", wake);
    },
    schedule,
  };
}
