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

export interface VirtualNodeWire {
  id: string;
  parent: string | null;
  bounds: Rect;
  rotation_rad: number;
  z_order: string;
  kind: Record<string, unknown>;
}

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

function buildTextZone(nextZ: () => string): { nodes: VirtualNodeWire[]; texts: { id: string; text: string }[] } {
  const secId = "vstress-sec-text";
  const nodes: VirtualNodeWire[] = [
    makeSection(
      {
        id: secId,
        title: "1. Text, KaTeX & Connectors (72 cards, 24 edges)",
        bounds: { x: 0, y: 0, width: 2560, height: 1860 },
        fill: { l: 0.94, c: 0.02, h: 250, a: 0.55 },
      },
      nextZ,
    ),
  ];
  const texts: { id: string; text: string }[] = [];
  const samples = [
    "# Frame Budget\nTarget **8.33ms** on 120Hz ProMotion.\n- Measure `wasmPrepMs` + `gpuMs`\n- Formula: $$R = \\frac{\\sum \\max(0, \\Delta t - B)}{T}$$",
    "## Spatial Culling\nViewport frustum skips offscreen nodes.\n1. R-tree query in `O(log n)`\n2. Pack camera-relative floats\n- Check $\\alpha \\in [0, 1]$",
    "### Slug Bézier Curves\nQuadratic curves evaluated in fragment shader:\n$$B(t) = (1-t)^2 P_0 + 2(1-t)t P_1 + t^2 P_2$$",
    "## Mipmap LOD\nTrilinear sampling eliminates 4K photo aliasing during pinch-zoom.\n- Clamp base to `3072px`\n- Generate full `log2` chain",
  ];
  const fills: Oklch[] = [
    { l: 0.98, c: 0.01, h: 90, a: 1 },
    { l: 0.96, c: 0.03, h: 240, a: 1 },
    { l: 0.96, c: 0.03, h: 150, a: 1 },
    { l: 0.97, c: 0.03, h: 65, a: 1 },
  ];
  const fallbackFill: Oklch = { l: 0.98, c: 0.01, h: 90, a: 1 };
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 9; col++) {
      const idx = row * 9 + col;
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
          fill: fills[idx % fills.length] ?? fallbackFill,
          style: {
            chrome: "card",
            sizing: "auto_height",
            align: "left",
            font: idx % 2 === 0 ? "sans" : "serif",
            base_font_size: 14,
          },
        },
      });
      texts.push({ id, text: `${samples[idx % samples.length] ?? ""}\n\nCard #${idx + 1}` });
    }
  }
  return { nodes, texts };
}

function buildMediaZone(blobHashes: readonly string[], nextZ: () => string): VirtualNodeWire[] {
  const secId = "vstress-sec-media";
  const hasHdr = blobHashes.length >= 3;
  const summary = hasHdr ? "6 SDR, 2 HDR PQ" : `${blobHashes.length > 0 ? 8 : 0} images`;
  const nodes: VirtualNodeWire[] = [
    makeSection(
      {
        id: secId,
        title: `2. Media & Mipmap Gallery (${summary})`,
        bounds: { x: 2680, y: 0, width: 2240, height: 1860 },
        fill: { l: 0.94, c: 0.025, h: 45, a: 0.55 },
      },
      nextZ,
    ),
  ];
  if (blobHashes.length === 0) return nodes;
  const slots = [
    { x: 2740, y: 90, w: 640, h: 360, rot: 0 },
    { x: 3420, y: 90, w: 640, h: 360, rot: 0.02 },
    { x: 4100, y: 90, w: 760, h: 428, rot: -0.02 },
    { x: 2740, y: 500, w: 960, h: 540, rot: 0 },
    { x: 3740, y: 540, w: 1100, h: 619, rot: 0.015 },
    { x: 2740, y: 1120, w: 680, h: 383, rot: -0.015 },
    { x: 3460, y: 1200, w: 680, h: 383, rot: 0 },
    { x: 4180, y: 1200, w: 680, h: 383, rot: 0.02 },
  ];
  slots.forEach((s, i) => {
    const hash = hasHdr && i >= 6 ? blobHashes[2] : blobHashes[i % Math.min(2, blobHashes.length)];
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
  return nodes;
}

function buildInkZone(nextZ: () => string): VirtualNodeWire[] {
  const secId = "vstress-sec-ink";
  const nodes: VirtualNodeWire[] = [
    makeSection(
      {
        id: secId,
        title: "3. Dense & Translucent Ink (60 strokes)",
        bounds: { x: 0, y: 1960, width: 2560, height: 1240 },
        fill: { l: 0.94, c: 0.025, h: 155, a: 0.55 },
      },
      nextZ,
    ),
  ];
  for (let i = 0; i < 60; i++) {
    const ox = 80 + (i % 10) * 242;
    const oy = 2070 + Math.floor(i / 10) * 185;
    const translucent = i % 2 === 1;
    const pts: { dx: number; dy: number; dt_ms: number; pressure: number; tilt_x: number; tilt_y: number }[] = [];
    let prevX = 0;
    let prevY = 0;
    for (let step = 1; step <= 48; step++) {
      const t = step / 48;
      const nx = t * 210;
      const ny = Math.sin(t * Math.PI * 5 + i * 0.6) * 44 + Math.cos(t * Math.PI * 2) * 14;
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
        points: pts,
      },
    });
  }
  return nodes;
}

function buildConnectorAndWidgetZone(nextZ: () => string): VirtualNodeWire[] {
  const secId = "vstress-sec-widgets";
  const nodes: VirtualNodeWire[] = [
    makeSection(
      {
        id: secId,
        title: "4. Live HTML Widgets (4 interactive, Z-Split)",
        bounds: { x: 2680, y: 1960, width: 2240, height: 1240 },
        fill: { l: 0.94, c: 0.025, h: 310, a: 0.55 },
      },
      nextZ,
    ),
  ];
  for (let i = 0; i < 24; i++) {
    const a = i * 3;
    const b = Math.min(71, a + 1);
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
  for (let i = 0; i < 4; i++) {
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
      bounds: { x: 2740 + (i % 2) * 520, y: 2070 + Math.floor(i / 2) * 380, width: 480, height: 340 },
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

/** Build the deterministic 4-zone stress benchmark snapshot payload. */
export function buildVirtualStressScene(blobHashes: readonly string[]): {
  nodes: VirtualNodeWire[];
  texts: { id: string; text: string }[];
} {
  const nextZ = makeZGen();
  const textZone = buildTextZone(nextZ);
  return {
    nodes: [
      ...textZone.nodes,
      ...buildMediaZone(blobHashes, nextZ),
      ...buildInkZone(nextZ),
      ...buildConnectorAndWidgetZone(nextZ),
    ],
    texts: textZone.texts,
  };
}
