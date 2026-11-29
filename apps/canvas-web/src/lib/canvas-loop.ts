interface LoopHooks {
  signal: AbortSignal;
  input: {
    flushFrame: (nowMs: number) => boolean;
    hasPendingFrame: () => boolean;
  };
  onDirty: () => void;
  onStep: (dtSecs: number, isDark: boolean) => boolean;
}

/** Drive demand-driven canvas frames, stopping RAF whenever canvas, presence, and input springs settle. */
export function createCanvasRafLoop(hooks: LoopHooks): { start: () => void; stop: () => void; schedule: () => void } {
  const mediaDark = window.matchMedia("(prefers-color-scheme: dark)");
  const visualViewport = window.visualViewport;
  let rafId = 0;
  let started = false;
  let lastTickMs = 0;
  const canArm = (): boolean => started && !hooks.signal.aborted && rafId === 0;
  const tick = (nowMs: number): void => {
    rafId = 0;
    if (!started || hooks.signal.aborted) return;
    const dtSecs = lastTickMs > 0 ? Math.min(Math.max((nowMs - lastTickMs) / 1000, 0), 0.1) : 0;
    lastTickMs = nowMs;
    if (hooks.input.flushFrame(nowMs)) hooks.onDirty();
    const keepGoing = hooks.onStep(dtSecs, mediaDark.matches);
    if (canArm() && (keepGoing || hooks.input.hasPendingFrame())) rafId = requestAnimationFrame(tick);
  };
  const schedule = (): void => {
    if (!canArm()) return;
    lastTickMs = performance.now();
    rafId = requestAnimationFrame(tick);
  };
  const wake = (): void => {
    hooks.onDirty();
    schedule();
  };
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
      mediaDark.removeEventListener("change", wake);
      window.removeEventListener("resize", wake);
      visualViewport?.removeEventListener("resize", wake);
    },
    schedule,
  };
}
