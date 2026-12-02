const ZOOM_BUCKETS = [1, 1.5, 2, 3, 4] as const;
const MAX_BACKING_EDGE_PX = 3840;
const HYSTERESIS_RATIO = 0.15;
const PROMOTE_THRESHOLD = 0.85;

export interface ZoomBucketInput {
  zoom: number;
  worldWidth: number;
  worldHeight: number;
  dpr: number;
  previous?: number | undefined;
  maxBackingEdgePx?: number | undefined;
}

function isWithinHysteresis(prev: number | undefined, desired: number, maxScale: number): prev is number {
  if (prev === undefined || prev < 1 || prev > maxScale) return false;
  return desired >= prev * (1 - HYSTERESIS_RATIO) && desired <= prev * (1 + HYSTERESIS_RATIO);
}

function pickZoomBucket(desired: number, maxScale: number): number {
  let chosen = 1;
  for (const bucket of ZOOM_BUCKETS) {
    if (bucket > maxScale) break;
    if (desired >= bucket * PROMOTE_THRESHOLD) chosen = bucket;
  }
  return chosen;
}

/**
 * Choose a discrete rasterization scale bucket (`1`, `1.5`, `2`, `3`, `4`) for a zoomed HTML widget or
 * live webpage so text and vectors stay crisp at high zoom while bounding GPU texture memory and avoiding
 * boundary thrashing via hysteresis.
 */
export function computeSettledZoomBucket(input: ZoomBucketInput): number {
  const maxEdge = Math.max(256, input.maxBackingEdgePx ?? MAX_BACKING_EDGE_PX);
  const longestWorld = Math.max(1, input.worldWidth, input.worldHeight);
  const safeDpr = Math.max(1, Number.isFinite(input.dpr) ? input.dpr : 1);
  const maxScale = Math.max(1, maxEdge / (longestWorld * safeDpr));
  const desired = Math.max(1, Math.min(maxScale, Number.isFinite(input.zoom) ? input.zoom : 1));
  return isWithinHysteresis(input.previous, desired, maxScale) ? input.previous : pickZoomBucket(desired, maxScale);
}
