import type { BezierSegmentData, ToolbarIconsAsset, Vec3 } from "#lib/gpu/toolbar-3d-curves";

// Exact approved Context app icon curve from render_final_icon.py (commit e4c88cfa):
// loops=5, size=35.75, depth=0.305, width=0.86, weight=8.0, squash=0.9 (outer-only loopComp),
// tilt=-20 deg, flip=false, scaled uniformly around (50, 50) to fill the 100x100 icon box.
const LOOPS = 5;
const SEGMENTS_PER_LOBE = 12;
const TOTAL_SEGMENTS = LOOPS * SEGMENTS_PER_LOBE;
const CHUNK_SIZE = 6;
const CENTER = 50;

const ICON_SIZE = 35.75;
const ICON_DEPTH = 0.305;
const ICON_WIDTH = 0.86;
const ICON_HALF_WEIGHT = 4.0;
const ICON_SQUASH = 0.9;
const ICON_TILT_RAD = (-20 * Math.PI) / 180;
const TILT_COS = Math.cos(ICON_TILT_RAD);
const TILT_SIN = Math.sin(ICON_TILT_RAD);

// Uniform scale around (50, 50) so outer radius (35.75 + 4 = 39.75) fills ~43 units cleanly
const FILL_SCALE = 43.0 / (ICON_SIZE + ICON_HALF_WEIGHT);
const TUBE_RADIUS = ICON_HALF_WEIGHT * FILL_SCALE;
const Z_AMP = 4.65;

function sampleIconCurve(t: number): Vec3 {
  const th = t - Math.PI / 2;
  const phi = LOOPS * t;
  const dep = ICON_SIZE * ICON_DEPTH;
  const ringR = ICON_SIZE - dep;
  const cu = Math.cos(th);
  const su = Math.sin(th);
  const a = Math.cos(phi) * dep;
  const b = Math.sin(phi) * dep * ICON_WIDTH;
  // Outer-only squash compensation: squashes outer ring to 0.9 while keeping all 5 inner loops circular (1.0)
  const outerBlend = 0.5 * (1 + Math.cos(phi));
  const sqEff = 1 + (ICON_SQUASH - 1) * outerBlend;
  const sx = ringR * cu + a * cu - b * su;
  const sy = (ringR * su + a * su + b * cu) * sqEff;
  const x = CENTER + (sx * TILT_COS - sy * TILT_SIN) * FILL_SCALE;
  const y = CENTER + (sx * TILT_SIN + sy * TILT_COS) * FILL_SCALE;
  const z = Z_AMP * Math.sin(phi);
  return [x, y, z];
}

function midpoint(a: Vec3, b: Vec3): Vec3 {
  return [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]), 0.5 * (a[2] + b[2])];
}

function buildChunkBounds(
  beziers: readonly BezierSegmentData[],
  start: number,
  count: number,
): { bmin: Vec3; bmax: Vec3; start: number; count: number } {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = start; i < start + count; i++) {
    const seg = beziers[i];
    if (!seg) continue;
    const pad = seg.r + 0.5;
    for (const pt of [seg.A, seg.B, seg.C]) {
      minX = Math.min(minX, pt[0] - pad);
      minY = Math.min(minY, pt[1] - pad);
      minZ = Math.min(minZ, pt[2] - pad);
      maxX = Math.max(maxX, pt[0] + pad);
      maxY = Math.max(maxY, pt[1] + pad);
      maxZ = Math.max(maxZ, pt[2] + pad);
    }
  }
  return { bmin: [minX, minY, minZ], bmax: [maxX, maxY, maxZ], start, count };
}

/** Build the exact single-icon 3D Bezier asset matching Context's AppIcon loops sculpture. */
export function buildContextLogoAsset(): ToolbarIconsAsset {
  const ctrl: Vec3[] = [];
  for (let i = 0; i < TOTAL_SEGMENTS; i++) {
    ctrl.push(sampleIconCurve((i / TOTAL_SEGMENTS) * Math.PI * 2));
  }

  const beziers: BezierSegmentData[] = [];
  for (let i = 0; i < TOTAL_SEGMENTS; i++) {
    const prev = ctrl[(i + TOTAL_SEGMENTS - 1) % TOTAL_SEGMENTS];
    const curr = ctrl[i];
    const next = ctrl[(i + 1) % TOTAL_SEGMENTS];
    if (!prev || !curr || !next) continue;
    beziers.push({ A: midpoint(prev, curr), B: curr, C: midpoint(curr, next), r: TUBE_RADIUS });
  }

  const chunks = [];
  for (let start = 0; start < beziers.length; start += CHUNK_SIZE) {
    const count = Math.min(CHUNK_SIZE, beziers.length - start);
    chunks.push(buildChunkBounds(beziers, start, count));
  }

  return {
    icons: [
      {
        id: "context-logo",
        name: "Context",
        shortcut: "",
        bezStart: 0,
        bezCount: beziers.length,
        chunkStart: 0,
        chunkCount: chunks.length,
        rEst: TUBE_RADIUS,
      },
    ],
    chunks,
    beziers,
  };
}
