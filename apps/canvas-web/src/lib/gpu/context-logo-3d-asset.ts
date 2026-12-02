import type { BezierSegmentData, ToolbarIconsAsset, Vec3 } from "#lib/gpu/toolbar-3d-curves";

// Exact 5-loop torus coil fitted to apps/sidebar/resources/AppIcon.icon/Assets/loops.png
// (IoU > 0.90) normalized to the 100x100 toolbar coordinate space with z in [-4.65, +4.65].
const LOBES = 5;
const SEGMENTS_PER_LOBE = 10;
const TOTAL_SEGMENTS = LOBES * SEGMENTS_PER_LOBE;
const CHUNK_SIZE = 5;
const CENTER = 50;
const RING_RADIUS = 27.65;
const RADIAL_AMP = 11.75;
const TANGENT_AMP = 10.95;
const TANGENT_COS = 0.21;
const SCALE_X = 1.02;
const SCALE_Y = 0.97;
const Z_AMP = 4.55;
const TUBE_RADIUS = 4.35;
const PHASE_ROT = 0.598;

function sampleCoilPoint(theta: number): Vec3 {
  const phi = LOBES * theta;
  const ang = theta + PHASE_ROT;
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const rad = RING_RADIUS + RADIAL_AMP * Math.cos(phi);
  const tan = TANGENT_AMP * Math.sin(phi) + TANGENT_COS * Math.cos(phi);
  return [CENTER + (rad * ca - tan * sa) * SCALE_X, CENTER + (rad * sa + tan * ca) * SCALE_Y, Z_AMP * Math.sin(phi)];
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

/** Build the single-icon 3D Bezier asset for the Context 5-loop sculpture. */
export function buildContextLogoAsset(): ToolbarIconsAsset {
  const ctrl: Vec3[] = [];
  for (let i = 0; i < TOTAL_SEGMENTS; i++) {
    ctrl.push(sampleCoilPoint((i / TOTAL_SEGMENTS) * Math.PI * 2));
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
