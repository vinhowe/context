/** Measures and caches the host window's actual `requestAnimationFrame` refresh rate (60 / 90 / 120 / 144 Hz). */

const PROBE_FRAME_COUNT = 8;
const DEFAULT_HOST_HZ = 60;

let cachedHz = DEFAULT_HOST_HZ;
let probed = false;
let probing = false;
const listeners = new Set<(hz: number) => void>();

/** Snap a measured median frame gap (ms) to a canonical display refresh bucket. */
export function snapRefreshHz(medianGapMs: number): number {
  if (!Number.isFinite(medianGapMs) || medianGapMs <= 0) return DEFAULT_HOST_HZ;
  if (medianGapMs <= 7.6) return 144;
  if (medianGapMs <= 9.8) return 120;
  if (medianGapMs <= 12.8) return 90;
  return 60;
}

function finishProbe(gaps: number[]): void {
  probing = false;
  probed = true;
  if (gaps.length < 3) return;
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)] ?? 16.67;
  const next = snapRefreshHz(median);
  if (next === cachedHz) return;
  cachedHz = next;
  for (const fn of listeners) fn(cachedHz);
}

function ensureProbeStarted(): void {
  if (probed || probing || typeof globalThis.requestAnimationFrame !== "function") return;
  probing = true;
  const gaps: number[] = [];
  let prev = 0;
  let seen = 0;
  const step = (ts: number): void => {
    if (prev > 0) {
      const gap = ts - prev;
      if (gap >= 3.0 && gap <= 50.0) gaps.push(gap);
    }
    prev = ts;
    seen += 1;
    if (seen <= PROBE_FRAME_COUNT) {
      globalThis.requestAnimationFrame(step);
    } else {
      finishProbe(gaps);
    }
  };
  globalThis.requestAnimationFrame(step);
}

/** Return the host display's inferred refresh rate (defaults to `60` until the 8-frame probe resolves). */
export function getHostRefreshHz(): number {
  ensureProbeStarted();
  return cachedHz;
}

/** Subscribe to host refresh-rate resolution (used to upgrade sandboxed widgets from 60Hz on 120/144Hz displays). */
export function subscribeHostRefreshHz(onChange: (hz: number) => void): () => void {
  ensureProbeStarted();
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}
