interface Oklch {
  l: number;
  c: number;
  h: number;
  a: number;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type StressPresetId = "standard" | "mega";

export interface VirtualNodeWire {
  id: string;
  parent: string | null;
  bounds: Rect;
  rotation_rad: number;
  z_order: string;
  kind: Record<string, unknown>;
}

interface StressPresetSpec {
  rows: number;
  cols: number;
  connectors: number;
  mediaCount: number;
  hdrMediaCount: number;
  inkCount: number;
  inkCols: number;
  widgetCount: number;
  widgetCols: number;
}

const PRESET_SPECS: Record<StressPresetId, StressPresetSpec> = {
  standard: {
    rows: 8,
    cols: 9,
    connectors: 24,
    mediaCount: 8,
    hdrMediaCount: 2,
    inkCount: 60,
    inkCols: 10,
    widgetCount: 4,
    widgetCols: 2,
  },
  mega: {
    rows: 24,
    cols: 24,
    connectors: 160,
    mediaCount: 24,
    hdrMediaCount: 6,
    inkCount: 300,
    inkCols: 25,
    widgetCount: 8,
    widgetCols: 4,
  },
};

const TEXT_SAMPLES = [
  "# Frame Budget\nTarget **8.33ms** on 120Hz ProMotion.\n- Measure `wasmPrepMs` + `gpuMs`\n- Formula: $$R = \\frac{\\sum \\max(0, \\Delta t - B)}{T}$$",
  "## Spatial Culling\nViewport frustum skips offscreen nodes.\n1. R-tree query in `O(log n)`\n2. Pack camera-relative floats\n- Check $\\alpha \\in [0, 1]$",
  "### Slug Bézier Curves\nQuadratic curves evaluated in fragment shader:\n$$B(t) = (1-t)^2 P_0 + 2(1-t)t P_1 + t^2 P_2$$",
  "## Mipmap LOD\nTrilinear sampling eliminates 4K photo aliasing during pinch-zoom.\n- Clamp base to `3072px`\n- Generate full `log2` chain",
] as const;

const CARD_FILLS: readonly Oklch[] = [
  { l: 0.98, c: 0.01, h: 90, a: 1 },
  { l: 0.96, c: 0.03, h: 240, a: 1 },
  { l: 0.96, c: 0.03, h: 150, a: 1 },
  { l: 0.97, c: 0.03, h: 65, a: 1 },
];

const FALLBACK_FILL: Oklch = { l: 0.98, c: 0.01, h: 90, a: 1 };

const STANDARD_MEDIA_SLOTS = [
  { dx: 60, y: 90, w: 640, h: 360, rot: 0 },
  { dx: 740, y: 90, w: 640, h: 360, rot: 0.02 },
  { dx: 1420, y: 90, w: 760, h: 428, rot: -0.02 },
  { dx: 60, y: 500, w: 960, h: 540, rot: 0 },
  { dx: 1060, y: 540, w: 1100, h: 619, rot: 0.015 },
  { dx: 60, y: 1120, w: 680, h: 383, rot: -0.015 },
  { dx: 780, y: 1200, w: 680, h: 383, rot: 0 },
  { dx: 1500, y: 1200, w: 680, h: 383, rot: 0.02 },
] as const;

function makeZGen(): () => string {
  let seq = 1;
  return () => `a${String(seq++).padStart(5, "0")}`;
}

function makeSection(
  spec: { id: string; title: string; bounds: Rect; fill: Oklch },
  nextZ: () => string,
): VirtualNodeWire {
  return {
    id: spec.id,
    parent: null,
    bounds: spec.bounds,
    rotation_rad: 0,
    z_order: nextZ(),
    kind: { type: "section", title: spec.title, fill: spec.fill },
  };
}

function buildTextZone(
  spec: StressPresetSpec,
  nextZ: () => string,
): { nodes: VirtualNodeWire[]; texts: { id: string; text: string }[]; bounds: Rect } {
  const secId = "vstress-sec-text";
  const cardCount = spec.rows * spec.cols;
  const bounds: Rect = { x: 0, y: 0, width: 40 + spec.cols * 276 + 36, height: 80 + spec.rows * 218 + 36 };
  const nodes: VirtualNodeWire[] = [
    makeSection(
      {
        id: secId,
        title: `1. Text, KaTeX & Connectors (${cardCount} cards, ${spec.connectors} edges)`,
        bounds,
        fill: { l: 0.94, c: 0.02, h: 250, a: 0.55 },
      },
      nextZ,
    ),
  ];
  const texts: { id: string; text: string }[] = [];
  for (let row = 0; row < spec.rows; row++) {
    for (let col = 0; col < spec.cols; col++) {
      const idx = row * spec.cols + col;
      const id = `vstress-card-${String(idx)}`;
      nodes.push({
        id,
        parent: secId,
        bounds: { x: 40 + col * 276, y: 80 + row * 218, width: 256, height: 196 },
        rotation_rad: 0,
        z_order: nextZ(),
        kind: {
          type: "card",
          text_key: `card:${id}`,
          fill: CARD_FILLS[idx % CARD_FILLS.length] ?? FALLBACK_FILL,
          style: {
            chrome: "card",
            sizing: "auto_height",
            align: "left",
            font: idx % 2 === 0 ? "sans" : "serif",
            base_font_size: 14,
          },
        },
      });
      texts.push({ id, text: `${TEXT_SAMPLES[idx % TEXT_SAMPLES.length] ?? ""}\n\nCard #${idx + 1}` });
    }
  }
  return { nodes, texts, bounds };
}

function mediaSlotLayout(
  preset: StressPresetId,
  spec: StressPresetSpec,
  originX: number,
): { slots: { x: number; y: number; w: number; h: number; rot: number }[]; width: number; height: number } {
  if (preset === "standard") {
    return {
      slots: STANDARD_MEDIA_SLOTS.map((s) => ({ x: originX + s.dx, y: s.y, w: s.w, h: s.h, rot: s.rot })),
      width: 2240,
      height: 1860,
    };
  }
  const cols = 4;
  const rows = Math.ceil(spec.mediaCount / cols);
  const slots: { x: number; y: number; w: number; h: number; rot: number }[] = [];
  for (let i = 0; i < spec.mediaCount; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const rot = i % 3 === 0 ? 0 : i % 3 === 1 ? 0.015 : -0.015;
    slots.push({ x: originX + 60 + col * 680, y: 90 + row * 400, w: 640, h: 360, rot });
  }
  return { slots, width: 60 + cols * 680 + 20, height: 90 + rows * 400 + 50 };
}

function buildMediaZone(
  preset: StressPresetId,
  blobHashes: readonly string[],
  originX: number,
  nextZ: () => string,
): { nodes: VirtualNodeWire[]; width: number; height: number } {
  const spec = PRESET_SPECS[preset];
  const secId = "vstress-sec-media";
  const layout = mediaSlotLayout(preset, spec, originX);
  const hasHdr = blobHashes.length >= 3;
  const sdrCount = spec.mediaCount - spec.hdrMediaCount;
  const summary = hasHdr
    ? `${sdrCount} SDR, ${spec.hdrMediaCount} HDR PQ`
    : `${blobHashes.length > 0 ? spec.mediaCount : 0} images`;
  const nodes: VirtualNodeWire[] = [
    makeSection(
      {
        id: secId,
        title: `2. Media & Mipmap Gallery (${summary})`,
        bounds: { x: originX, y: 0, width: layout.width, height: layout.height },
        fill: { l: 0.94, c: 0.025, h: 45, a: 0.55 },
      },
      nextZ,
    ),
  ];
  if (blobHashes.length === 0) return { nodes, width: layout.width, height: layout.height };
  layout.slots.forEach((s, i) => {
    const hash = hasHdr && i >= sdrCount ? blobHashes[2] : blobHashes[i % Math.min(2, blobHashes.length)];
    if (!hash) return;
    nodes.push({
      id: `vstress-media-${String(i)}`,
      parent: secId,
      bounds: { x: s.x, y: s.y, width: s.w, height: s.h },
      rotation_rad: s.rot,
      z_order: nextZ(),
      kind: { type: "media", source: { kind: "image", blob: hash, mime: "image/png" }, is_locked: false },
    });
  });
  return { nodes, width: layout.width, height: layout.height };
}

function buildInkPoints(seed: number): {
  dx: number;
  dy: number;
  dt_ms: number;
  pressure: number;
  tilt_x: number;
  tilt_y: number;
}[] {
  const pts: { dx: number; dy: number; dt_ms: number; pressure: number; tilt_x: number; tilt_y: number }[] = [];
  let prevX = 0;
  let prevY = 0;
  for (let step = 1; step <= 48; step++) {
    const t = step / 48;
    const nx = t * 210;
    const ny = Math.sin(t * Math.PI * 5 + seed * 0.6) * 44 + Math.cos(t * Math.PI * 2) * 14;
    pts.push({
      dx: nx - prevX,
      dy: ny - prevY,
      dt_ms: 8,
      pressure: 0.35 + 0.5 * Math.sin(t * Math.PI),
      tilt_x: 0,
      tilt_y: 0,
    });
    prevX = nx;
    prevY = ny;
  }
  return pts;
}

function buildInkZone(
  spec: StressPresetSpec,
  originY: number,
  minWidth: number,
  nextZ: () => string,
): { nodes: VirtualNodeWire[]; height: number } {
  const secId = "vstress-sec-ink";
  const inkRows = Math.ceil(spec.inkCount / spec.inkCols);
  const width = Math.max(minWidth, 80 + spec.inkCols * 242 + 60);
  const height = 110 + inkRows * 185 + 20;
  const nodes: VirtualNodeWire[] = [
    makeSection(
      {
        id: secId,
        title: `3. Dense & Translucent Ink (${spec.inkCount} strokes)`,
        bounds: { x: 0, y: originY, width, height },
        fill: { l: 0.94, c: 0.025, h: 155, a: 0.55 },
      },
      nextZ,
    ),
  ];
  for (let i = 0; i < spec.inkCount; i++) {
    const ox = 80 + (i % spec.inkCols) * 242;
    const oy = originY + 110 + Math.floor(i / spec.inkCols) * 185;
    const translucent = i % 2 === 1;
    nodes.push({
      id: `vstress-ink-${String(i)}`,
      parent: secId,
      bounds: { x: ox, y: oy - 62, width: 214, height: 124 },
      rotation_rad: 0,
      z_order: nextZ(),
      kind: {
        type: "ink",
        origin: { x: ox, y: oy },
        created_at_ms: 1700000000000 + i,
        color: { l: translucent ? 0.62 : 0.32, c: 0.17, h: (i * 29) % 360, a: translucent ? 0.45 : 1.0 },
        base_width: translucent ? 10 : 3.5,
        points: buildInkPoints(i),
      },
    });
  }
  return { nodes, height };
}

function buildConnectors(spec: StressPresetSpec, nextZ: () => string): VirtualNodeWire[] {
  const cardCount = spec.rows * spec.cols;
  const stride = Math.max(1, Math.floor(cardCount / spec.connectors));
  const nodes: VirtualNodeWire[] = [];
  for (let i = 0; i < spec.connectors; i++) {
    const a = (i * stride) % Math.max(1, cardCount - 1);
    const b = Math.min(cardCount - 1, a + 1);
    nodes.push({
      id: `vstress-conn-${String(i)}`,
      parent: null,
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      rotation_rad: 0,
      z_order: nextZ(),
      kind: {
        type: "connector",
        start: { kind: "bound", node_id: `vstress-card-${String(a)}`, anchor: { x: 1, y: 0.5 } },
        end: { kind: "bound", node_id: `vstress-card-${String(b)}`, anchor: { x: 0, y: 0.5 } },
        color: { l: 0.48, c: 0.12, h: (i * 37) % 360, a: 0.9 },
        width: 2.5,
        start_cap: "none",
        end_cap: "arrow",
        ...(i % 4 === 0 ? { label: `edge ${i + 1}` } : {}),
      },
    });
  }
  return nodes;
}

function buildWidgetZone(
  spec: StressPresetSpec,
  origin: { x: number; y: number; width: number; height: number },
  nextZ: () => string,
): VirtualNodeWire[] {
  const secId = "vstress-sec-widgets";
  const nodes: VirtualNodeWire[] = [
    makeSection(
      {
        id: secId,
        title: `4. Live HTML Widgets (${spec.widgetCount} interactive, Z-Split)`,
        bounds: { x: origin.x, y: origin.y, width: origin.width, height: origin.height },
        fill: { l: 0.94, c: 0.025, h: 310, a: 0.55 },
      },
      nextZ,
    ),
    ...buildConnectors(spec, nextZ),
  ];
  for (let i = 0; i < spec.widgetCount; i++) {
    const hue = 210 + i * 35;
    const html =
      `<!doctype html><html><body style="margin:0;padding:16px;font:13px/1.4 system-ui;background:oklch(0.97 0.02 ${hue});color:#18181b">` +
      `<h3 style="margin:0 0 8px">Stress Widget #${i + 1}</h3>` +
      `<p style="margin:0 0 10px;opacity:.75">Virtual perf widget (resets on open)</p>` +
      `<button id="b" style="padding:6px 12px;border-radius:6px;border:1px solid #d4d4d8;background:#fff;cursor:pointer">Clicks: 0</button>` +
      `<script>let n=0;const b=document.getElementById('b');b.onclick=()=>{b.textContent='Clicks: '+(++n)};</script></body></html>`;
    nodes.push({
      id: `vstress-widget-${String(i)}`,
      parent: secId,
      bounds: {
        x: origin.x + 60 + (i % spec.widgetCols) * 520,
        y: origin.y + 110 + Math.floor(i / spec.widgetCols) * 380,
        width: 480,
        height: 340,
      },
      rotation_rad: 0,
      z_order: nextZ(),
      kind: {
        type: "widget",
        bundle_id: `dev.perf.widget.${String(i)}`,
        state_json: JSON.stringify({ clicks: 0, idx: i }),
        title: `Stress Widget #${i + 1}`,
        html,
        summary: `Perf stress HTML widget #${i + 1}`,
      },
    });
  }
  return nodes;
}

/** Build the deterministic 4-zone stress benchmark snapshot payload (`standard` 1x or `mega` 10x). */
export function buildVirtualStressScene(
  blobHashes: readonly string[],
  preset: StressPresetId = "standard",
): {
  nodes: VirtualNodeWire[];
  texts: { id: string; text: string }[];
} {
  const spec = PRESET_SPECS[preset];
  const nextZ = makeZGen();
  const textZone = buildTextZone(spec, nextZ);
  const mediaOriginX = textZone.bounds.width + 120;
  const mediaZone = buildMediaZone(preset, blobHashes, mediaOriginX, nextZ);
  const inkOriginY = Math.max(textZone.bounds.height, mediaZone.height) + 100;
  const inkZone = buildInkZone(spec, inkOriginY, textZone.bounds.width, nextZ);
  const widgetRows = Math.ceil(spec.widgetCount / spec.widgetCols);
  const widgetWidth = Math.max(mediaZone.width, 60 + spec.widgetCols * 520 + 60);
  const widgetHeight = Math.max(inkZone.height, 110 + widgetRows * 380 + 80);
  const widgetOriginX = Math.max(mediaOriginX, textZone.bounds.width + 120);
  return {
    nodes: [
      ...textZone.nodes,
      ...mediaZone.nodes,
      ...inkZone.nodes,
      ...buildWidgetZone(spec, { x: widgetOriginX, y: inkOriginY, width: widgetWidth, height: widgetHeight }, nextZ),
    ],
    texts: textZone.texts,
  };
}
