#!/usr/bin/env -S node --experimental-strip-types
/**
 * Generate (or reset) a deterministic dev-only `perf-stress` benchmark board on `canvas-server`.
 * Exercises all 4 rendering subsystems in distinct labeled zones:
 *   1. Text & Math Wall (72 rich Markdown + KaTeX cards -> Parley + Slug Bézier glyphs)
 *   2. HDR Media Gallery (reuses existing `.local/canvas-dev/blobs` HDR photos -> HDR + mipmaps)
 *   3. Dense Ink & Translucent Strokes (60 multi-point strokes -> SDF capsules + isolated layers)
 *   4. Connectors & Interactive Widgets (24 elbow connectors + 4 live HTML widgets -> Z-Split)
 *
 * Usage:
 *   node scripts/seed-perf-stress-board.ts [--url http://127.0.0.1:4511] [--board perf-stress]
 */

import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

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

interface NodeWire {
  id: string;
  parent: string | null;
  bounds: Rect;
  rotation_rad: number;
  z_order: string;
  kind: Record<string, unknown>;
}

function parseFlag(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const baseUrl = (parseFlag("--url") ?? process.env.CANVAS_SERVER_URL ?? "http://127.0.0.1:4511").replace(/\/$/, "");
const boardId = parseFlag("--board") ?? "perf-stress";
const blobDir = resolve(parseFlag("--blobs-dir") ?? ".local/canvas-dev/blobs");

let zSeq = 1;
const nextZ = (): string => `a${String(zSeq++).padStart(5, "0")}`;

function discoverDevBlobs(): string[] {
  const hashes: string[] = [];
  try {
    for (const prefix of readdirSync(blobDir)) {
      for (const file of readdirSync(join(blobDir, prefix))) {
        if (/^[0-9a-f]{64}$/.test(file)) hashes.push(file);
      }
    }
  } catch {
    // No local dev blobs available; skip media gallery nodes.
  }
  return hashes.sort();
}

function extractSsePayload(text: string): string {
  if (!text.startsWith("data:")) return text;
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return line ? line.slice(5) : text;
}

function parseMcpResponse(name: string, text: string): unknown {
  const parsed = JSON.parse(extractSsePayload(text)) as {
    error?: { message: string };
    result?: { isError?: boolean; content?: { text?: string }[] };
  };
  if (parsed.error) throw new Error(`MCP ${name}: ${parsed.error.message}`);
  if (parsed.result?.isError) throw new Error(`MCP ${name}: ${parsed.result.content?.[0]?.text ?? "tool error"}`);
  return parsed.result;
}

async function mcpCall(name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`MCP ${name} HTTP ${res.status}: ${text.slice(0, 200)}`);
  return parseMcpResponse(name, text);
}

async function recreateBoard(): Promise<void> {
  await fetch(`${baseUrl}/api/boards/${encodeURIComponent(boardId)}`, { method: "DELETE" }).catch(() => undefined);
  const res = await fetch(`${baseUrl}/api/boards`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: boardId, title: "Perf Stress Benchmark", tags: ["dev", "perf"] }),
  });
  if (!res.ok) throw new Error(`POST /api/boards HTTP ${res.status}: ${await res.text()}`);
}

function makeSection(id: string, title: string, bounds: Rect, fill: Oklch): NodeWire {
  return { id, parent: null, bounds, rotation_rad: 0, z_order: nextZ(), kind: { type: "section", title, fill } };
}

function buildTextZone(): { nodes: NodeWire[]; texts: { id: string; text: string }[] } {
  const secId = "stress-sec-text";
  const nodes: NodeWire[] = [
    makeSection(
      secId,
      "1 · Text, KaTeX & Connectors (72 cards, 24 edges)",
      { x: 0, y: 0, width: 2560, height: 1860 },
      { l: 0.94, c: 0.02, h: 250, a: 0.55 },
    ),
  ];
  const texts: { id: string; text: string }[] = [];
  const samples = [
    "# Frame Budget\nTarget **8.33ms** on 120Hz ProMotion.\n- Measure `wasmPrepMs` + `gpuMs`\n- Formula: $$R = \\frac{\\sum \\max(0, \\Delta t - B)}{T}$$",
    "## Spatial Culling\nViewport frustum skips offscreen nodes.\n1. R-tree query in `O(log n)`\n2. Pack camera-relative floats\n- Check $\\alpha \\in [0, 1]$",
    "### Slug Bézier Curves\nQuadratic curves evaluated directly in fragment shader:\n$$B(t) = (1-t)^2 P_0 + 2(1-t)t P_1 + t^2 P_2$$",
    "## Mipmap LOD\nTrilinear sampling eliminates 4K photo aliasing during pinch-zoom.\n- Clamp base to `3072px`\n- Generate full `log2` chain",
  ];
  const fills: Oklch[] = [
    { l: 0.98, c: 0.01, h: 90, a: 1 },
    { l: 0.96, c: 0.03, h: 240, a: 1 },
    { l: 0.96, c: 0.03, h: 150, a: 1 },
    { l: 0.97, c: 0.03, h: 65, a: 1 },
  ];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 9; col++) {
      const idx = row * 9 + col;
      const id = `stress-card-${String(idx)}`;
      const defaultFill: Oklch = { l: 0.98, c: 0.01, h: 90, a: 1 };
      const fill = fills[idx % fills.length] ?? defaultFill;
      nodes.push({
        id,
        parent: secId,
        bounds: { x: 40 + col * 276, y: 80 + row * 218, width: 256, height: 196 },
        rotation_rad: 0,
        z_order: nextZ(),
        kind: {
          type: "card",
          text_key: `card:${id}`,
          fill,
          style: {
            chrome: "card",
            sizing: "auto_height",
            align: "left",
            font: idx % 2 === 0 ? "sans" : "serif",
            base_font_size: 14,
          },
        },
      });
      texts.push({ id, text: `${samples[idx % samples.length]}\n\nCard #${idx + 1}` });
    }
  }
  return { nodes, texts };
}

function buildMediaZone(blobHashes: readonly string[]): NodeWire[] {
  const secId = "stress-sec-media";
  const nodes: NodeWire[] = [
    makeSection(
      secId,
      `2 · HDR Media Gallery (${blobHashes.length > 0 ? 8 : 0} photos)`,
      { x: 2680, y: 0, width: 2240, height: 1860 },
      { l: 0.94, c: 0.025, h: 45, a: 0.55 },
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
    const hash = blobHashes[i % blobHashes.length];
    if (!hash) return;
    nodes.push({
      id: `stress-media-${String(i)}`,
      parent: secId,
      bounds: { x: s.x, y: s.y, width: s.w, height: s.h },
      rotation_rad: s.rot,
      z_order: nextZ(),
      kind: { type: "media", source: { kind: "image", blob: hash, mime: "image/jpeg" }, is_locked: false },
    });
  });
  return nodes;
}

function buildInkZone(): NodeWire[] {
  const secId = "stress-sec-ink";
  const nodes: NodeWire[] = [
    makeSection(
      secId,
      "3 · Dense & Translucent Ink (60 strokes)",
      { x: 0, y: 1960, width: 2560, height: 1240 },
      { l: 0.94, c: 0.025, h: 155, a: 0.55 },
    ),
  ];
  for (let i = 0; i < 60; i++) {
    const col = i % 10;
    const row = Math.floor(i / 10);
    const ox = 80 + col * 242;
    const oy = 2070 + row * 185;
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
      id: `stress-ink-${String(i)}`,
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

function buildConnectorAndWidgetZone(): NodeWire[] {
  const secId = "stress-sec-conn";
  const nodes: NodeWire[] = [
    makeSection(
      secId,
      "4 · Live HTML Widgets (4 interactive, Z-Split)",
      { x: 2680, y: 1960, width: 2240, height: 1240 },
      { l: 0.94, c: 0.025, h: 310, a: 0.55 },
    ),
  ];
  for (let i = 0; i < 24; i++) {
    const a = i * 3;
    const b = Math.min(71, a + 1);
    nodes.push({
      id: `stress-conn-${String(i)}`,
      parent: null,
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      rotation_rad: 0,
      z_order: nextZ(),
      kind: {
        type: "connector",
        start: { kind: "bound", node_id: `stress-card-${String(a)}`, anchor: { x: 1, y: 0.5 } },
        end: { kind: "bound", node_id: `stress-card-${String(b)}`, anchor: { x: 0, y: 0.5 } },
        color: { l: 0.48, c: 0.12, h: (i * 37) % 360, a: 0.9 },
        width: 2.5,
        start_cap: "none",
        end_cap: "arrow",
        label: i % 4 === 0 ? `edge ${i + 1}` : undefined,
      },
    });
  }
  return nodes;
}

async function seedWidgets(): Promise<void> {
  const widgetHtml = (title: string, hue: number): string =>
    `<!doctype html><html><body style="margin:0;padding:16px;font:13px/1.4 system-ui;background:oklch(0.97 0.02 ${hue});color:#18181b">` +
    `<h3 style="margin:0 0 8px">${title}</h3>` +
    `<p style="margin:0 0 10px;opacity:.75">Interactive perf widget (Z-Split / LRU test)</p>` +
    `<button id="b" style="padding:6px 12px;border-radius:6px;border:1px solid #d4d4d8;background:#fff;cursor:pointer">Clicks: 0</button>` +
    `<script>let n=0;const b=document.getElementById('b');b.onclick=()=>{b.textContent='Clicks: '+(++n)};</script></body></html>`;
  for (let i = 0; i < 4; i++) {
    await mcpCall("canvas_create_widget", {
      board_id: boardId,
      node_id: `stress-widget-${String(i)}`,
      bundle_id: `dev.perf.widget.${String(i)}`,
      title: `Stress Widget #${i + 1}`,
      html: widgetHtml(`Stress Widget #${i + 1}`, 210 + i * 35),
      state_json: { clicks: 0, idx: i },
      summary: `Perf stress HTML widget #${i + 1}`,
      bounds: { x: 2740 + (i % 2) * 520, y: 2070 + Math.floor(i / 2) * 380, width: 480, height: 340 },
    });
  }
}

async function main(): Promise<void> {
  const blobs = discoverDevBlobs();
  await recreateBoard();
  const textZone = buildTextZone();
  const allNodes = [...textZone.nodes, ...buildMediaZone(blobs), ...buildInkZone(), ...buildConnectorAndWidgetZone()];
  await mcpCall("canvas_dispatch_command", {
    board_id: boardId,
    command: { cmd: "replace_nodes", remove: [], insert: allNodes, agent_turn: null },
  });
  for (const item of textZone.texts) {
    await mcpCall("canvas_edit_card_text", {
      board_id: boardId,
      node_id: item.id,
      utf16_start: 0,
      utf16_delete_len: 0,
      insert_text: item.text,
    });
  }
  await seedWidgets();
  console.log(
    `Seeded board "${boardId}" ("Perf Stress Benchmark") on ${baseUrl}: ` +
      `${allNodes.length + 4} nodes (72 cards, ${blobs.length > 0 ? 8 : 0} HDR photos, 60 ink strokes, 24 connectors, 4 HTML widgets).`,
  );
}

await main();
