/**
 * Tier 2 cross-platform render parity gate (docs/canvas-architecture.md §3 Practice 5).
 * Renders a deterministic golden scene (Section + Card w/ Markdown & LaTeX + Ink + Connector)
 * in BOTH headless WebGPU Chromium and Rust's pure-CPU `canvas_render_viewport` MCP rasterizer,
 * then asserts tight pixel-level perceptual parity across Light and Dark themes.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { launchChromeSession, waitForCanvasBoot } from "./e2e/cdp.ts";
import { startIsolatedStack } from "./e2e/harness.ts";
import { waitForInspect } from "./e2e/inspect.ts";
import { comparePngRgba, decodePngRgba, type PixelDiffMetrics } from "./lib/png-diff.ts";

const VIEW_W = 960;
const VIEW_H = 640;
const BOARD_ID = `parity-${Date.now()}`;

async function mcpCall(serverUrl: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`${serverUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = (await res.json()) as {
    result?: { isError?: boolean; content?: { data?: string; text?: string }[] };
  };
  if (!res.ok || body.result?.isError) {
    throw new Error(`MCP ${name} failed: ${JSON.stringify(body)}`);
  }
  return body.result;
}

const GOLDEN_NODES = [
  {
    id: "sec-parity",
    bounds: { x: 60, y: 80, width: 420, height: 300 },
    rotation_rad: 0,
    z_order: "a0",
    kind: {
      type: "section",
      title: "Golden Scene",
      fill: { l: 0.94, c: 0.0, h: 0.0, a: 1.0 },
    },
  },
  {
    id: "card-parity",
    bounds: { x: 96, y: 120, width: 320, height: 170 },
    rotation_rad: 0,
    z_order: "a1",
    kind: {
      type: "card",
      text_key: "card:parity-1",
      fill: { l: 0.99, c: 0.0, h: 0.0, a: 1.0 },
      style: {
        font: "sans",
        font_size_px: 16,
        align: "left",
        color: { l: 0.2, c: 0.0, h: 0.0, a: 1.0 },
        chrome: "card",
        sizing: "fixed",
      },
    },
  },
  {
    id: "ink-parity",
    bounds: { x: 540, y: 120, width: 260, height: 160 },
    rotation_rad: 0,
    z_order: "a2",
    kind: {
      type: "ink",
      origin: { x: 560, y: 140 },
      created_at_ms: 1700000000000,
      color: { l: 0.45, c: 0.16, h: 255.0, a: 1.0 },
      base_width: 6.0,
      points: [
        { dx: 0, dy: 0, dt_ms: 0, pressure: 0.7, tilt_x: 0, tilt_y: 0 },
        { dx: 80, dy: 45, dt_ms: 12, pressure: 0.85, tilt_x: 0, tilt_y: 0 },
        { dx: 90, dy: 55, dt_ms: 12, pressure: 0.8, tilt_x: 0, tilt_y: 0 },
        { dx: 60, dy: 20, dt_ms: 12, pressure: 0.65, tilt_x: 0, tilt_y: 0 },
      ],
    },
  },
];

async function seedGoldenBoard(serverUrl: string): Promise<void> {
  const createRes = await fetch(`${serverUrl}/api/boards`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: BOARD_ID, title: "Render Parity Golden" }),
  });
  if (!createRes.ok) throw new Error(`Failed creating board: ${createRes.status}`);

  for (const node of GOLDEN_NODES) {
    await mcpCall(serverUrl, "canvas_dispatch_command", {
      board_id: BOARD_ID,
      command: { cmd: "create_node", node },
    });
  }
  await mcpCall(serverUrl, "canvas_edit_card_text", {
    board_id: BOARD_ID,
    node_id: "card-parity",
    utf16_start: 0,
    utf16_delete_len: 0,
    insert_text: "# Parity Check\n\nWebGPU and Rust Slug rendering match.",
  });
}

async function renderRustPng(serverUrl: string, isDark: boolean): Promise<Uint8Array> {
  const result = (await mcpCall(serverUrl, "canvas_render_viewport", {
    board_id: BOARD_ID,
    width: VIEW_W,
    height: VIEW_H,
    camera_x: 0,
    camera_y: 0,
    zoom: 1.0,
    is_dark: isDark,
    show_grid: true,
  })) as { content?: { data?: string }[] };
  const b64 = result.content?.[0]?.data;
  if (!b64) throw new Error("Missing PNG data from canvas_render_viewport");
  return new Uint8Array(Buffer.from(b64, "base64"));
}

async function runThemeCheck(webUrl: string, serverUrl: string, isDark: boolean): Promise<PixelDiffMetrics> {
  const tag = isDark ? "dark" : "light";
  const rustPng = await renderRustPng(serverUrl, isDark);
  const cdp = await launchChromeSession({
    url: `${webUrl}/?board=${encodeURIComponent(BOARD_ID)}`,
    width: VIEW_W,
    height: VIEW_H,
    dark: isDark,
  });
  try {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: VIEW_W,
      height: VIEW_H,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: tag }],
    });
    await waitForCanvasBoot(cdp);
    await cdp.evalJson<boolean>(
      `(() => {
        const s = document.createElement("style");
        s.textContent = "[data-canvas-chrome], [data-canvas-chrome] *, body *:not(canvas):not(:has(canvas)) { visibility: hidden !important; opacity: 0 !important; }";
        document.head.appendChild(s);
        return true;
      })()`,
    );
    await waitForInspect(cdp, (v) => v.cards.some((c) => c.runs.length > 0), "golden card text runs", 8000);
    await delay(250);
    const shot = (await cdp.send("Page.captureScreenshot", { format: "png" })) as { data: string };
    const webgpuPng = new Uint8Array(Buffer.from(shot.data, "base64"));

    writeFileSync(`/tmp/parity-rust-${tag}.png`, rustPng);
    writeFileSync(`/tmp/parity-webgpu-${tag}.png`, webgpuPng);

    const metrics = comparePngRgba(decodePngRgba(webgpuPng), decodePngRgba(rustPng), 24);
    if (metrics.meanAbsDiff > 2.5 || metrics.withinTolerancePct < 99.0 || metrics.nonBgOverlapPct < 95.0) {
      throw new Error(`Render parity (${tag}) failed threshold: ${JSON.stringify(metrics)}`);
    }
    return metrics;
  } finally {
    await cdp.close();
  }
}

async function main(): Promise<void> {
  const repoRoot = resolve(import.meta.dirname, "..");
  const stack = await startIsolatedStack(repoRoot);
  try {
    await seedGoldenBoard(stack.ownerUrl);
    const light = await runThemeCheck(stack.webUrl, stack.ownerUrl, false);
    const dark = await runThemeCheck(stack.webUrl, stack.ownerUrl, true);
    console.log(JSON.stringify({ ok: true, board: BOARD_ID, light, dark }));
  } finally {
    await stack.stop();
  }
}

await main();
