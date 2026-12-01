/**
 * Live Chrome 157+/158 WebGPU HTML-in-Canvas end-to-end verification (Slice 7).
 * Verifies resting HTML-in-Canvas compositing, ink-over-widget exact z-order,
 * zero XSS at rest, and real raster PNG/WebP snapshot capture on deactivation.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { launchChromeSession } from "./e2e-cdp.ts";
import { startIsolatedStack } from "./e2e-harness.ts";
import type { CdpSession } from "./e2e-types.ts";
import { decodePngRgba } from "./lib/png-diff.ts";
import { waitForCanvasBoot } from "./verify-canvas-3b.ts";

const VIEW_W = 960;
const VIEW_H = 640;
const BOARD_ID = `hic-${Date.now()}`;

const WIDGET_HTML =
  '<div style="width:100%;height:100%;background:#10b981;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#fff;font:700 22px system-ui;">' +
  '<span id="lbl">RESTING-HTML</span>' +
  '<button id="bump" style="margin-top:8px;padding:6px 12px;border:0;border-radius:6px;background:#1d4ed8;color:#fff;">Bump</button>' +
  "</div>" +
  '<script>try{window.parent.__HIC_XSS=1;}catch(_e){}var b=document.getElementById("bump");if(b)b.addEventListener("click",function(){document.getElementById("lbl").textContent="BUMPED";if(window.widgetBridge)window.widgetBridge.setState({bumped:true},"Bumped");});</script>';

function ensureHtmlInCanvasChromeEnv(): void {
  if (process.env.CHROME_BIN) return;
  const candidate = join(homedir(), ".cache/ms-playwright/chromium-1254/chrome-linux64/chrome");
  if (existsSync(candidate)) process.env.CHROME_BIN = candidate;
}

async function mcpCall(serverUrl: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`${serverUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = (await res.json()) as { result?: { isError?: boolean } };
  if (!res.ok || body.result?.isError) throw new Error(`MCP ${name} failed: ${JSON.stringify(body)}`);
  return body.result;
}

function sampleRgba(
  png: { width: number; height: number; rgba: Uint8Array },
  x: number,
  y: number,
): [number, number, number, number] {
  const cx = Math.max(0, Math.min(png.width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(png.height - 1, Math.round(y)));
  const off = (cy * png.width + cx) * 4;
  return [png.rgba[off] ?? 0, png.rgba[off + 1] ?? 0, png.rgba[off + 2] ?? 0, png.rgba[off + 3] ?? 0];
}

async function seedWidgetAndInk(serverUrl: string): Promise<void> {
  const createRes = await fetch(`${serverUrl}/api/boards`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: BOARD_ID, title: "HTML-in-Canvas E2E" }),
  });
  if (!createRes.ok) throw new Error(`Failed creating board: ${createRes.status}`);

  const nodes = [
    {
      id: "w-hic",
      bounds: { x: 160, y: 140, width: 320, height: 220 },
      rotation_rad: 0,
      z_order: "a0",
      kind: {
        type: "widget",
        bundle_id: "e2e.hic",
        title: "Emerald Widget",
        html: WIDGET_HTML,
        state_json: '{"bumped":false}',
        snapshot_data_url: null,
        summary: "Resting",
        error_message: null,
      },
    },
    {
      id: "ink-over-hic",
      bounds: { x: 180, y: 235, width: 280, height: 30 },
      rotation_rad: 0,
      z_order: "a2",
      kind: {
        type: "ink",
        origin: { x: 180, y: 250 },
        created_at_ms: 1700000000000,
        color: { l: 0.6, c: 0.26, h: 29.0, a: 1.0 },
        base_width: 24.0,
        points: [
          { dx: 0, dy: 0, dt_ms: 0, pressure: 0.9, tilt_x: 0, tilt_y: 0 },
          { dx: 140, dy: 0, dt_ms: 10, pressure: 0.9, tilt_x: 0, tilt_y: 0 },
          { dx: 140, dy: 0, dt_ms: 10, pressure: 0.9, tilt_x: 0, tilt_y: 0 },
        ],
      },
    },
  ];
  for (const node of nodes) {
    await mcpCall(serverUrl, "canvas_dispatch_command", {
      board_id: BOARD_ID,
      command: { cmd: "create_node", node },
    });
  }
}

async function waitForDrawableIframe(cdp: CdpSession): Promise<Record<string, unknown>> {
  let domCheck: Record<string, unknown> = {};
  for (let i = 0; i < 40; i++) {
    domCheck = (await cdp.evalJson(`(() => {
      const c = document.querySelector("canvas");
      const ifr = c ? c.querySelector('iframe[data-canvas-html-widget="w-hic"]') : null;
      return {
        contentAttr: c ? c.getAttribute("content") : null,
        hasIframe: Boolean(ifr),
        drawableAttr: ifr ? ifr.hasAttribute("drawable") : false,
        sandboxAttr: ifr ? ifr.getAttribute("sandbox") : null,
        inertAttr: ifr ? ifr.hasAttribute("inert") : false,
        xssFlag: Boolean(window.__HIC_XSS),
      };
    })()`)) as Record<string, unknown>;
    if (domCheck.hasIframe) return domCheck;
    await delay(100);
  }
  return domCheck;
}

async function verifyRestingPixels(cdp: CdpSession): Promise<{ greenPx: number[]; redPx: number[] }> {
  const domCheck = await waitForDrawableIframe(cdp);
  assert.equal(domCheck.contentAttr, "drawable", `Expected content=drawable, got ${JSON.stringify(domCheck)}`);
  assert.equal(domCheck.hasIframe, true, "Expected pooled scriptless iframe child inside <canvas>");
  assert.equal(domCheck.drawableAttr, true, "Expected drawable attribute on widget iframe");
  assert.equal(domCheck.sandboxAttr, "allow-same-origin", "Resting iframe must be scriptless allow-same-origin");
  assert.equal(domCheck.inertAttr, true, "Resting iframe must be inert");
  assert.equal(domCheck.xssFlag, false, "Resting widget must NEVER execute script into parent");

  await delay(400);
  const shotRes = await cdp.send("Page.captureScreenshot", { format: "png" });
  const png = decodePngRgba(Buffer.from(String(shotRes.data), "base64"));
  const greenPx = sampleRgba(png, 220, 175);
  assert.ok(
    greenPx[1] > 140 && greenPx[1] > greenPx[0] + 60,
    `Expected emerald HTML-in-Canvas pixels at (220,175), got rgba(${greenPx.join(",")})`,
  );
  const redPx = sampleRgba(png, 320, 250);
  assert.ok(
    redPx[0] > 160 && redPx[0] > redPx[1] + 60,
    `Expected red ink ON TOP of live HTML widget at (320,250), got rgba(${redPx.join(",")})`,
  );
  return { greenPx, redPx };
}

async function pollRasterSnapshotReady(cdp: CdpSession): Promise<Record<string, unknown> | null> {
  for (let i = 0; i < 30; i++) {
    const widget = (await cdp.evalJson(`(() => {
      const insp = window.__canvasInspect ? window.__canvasInspect() : null;
      return insp && Array.isArray(insp.widgets) ? insp.widgets.find((w) => w.id === "w-hic") ?? null : null;
    })()`)) as Record<string, unknown> | null;
    if (widget && widget.hasSnapshot === true && widget.status === "snapshot") return widget;
    await delay(150);
  }
  return null;
}

async function verifyDeactivateRasterSnapshot(cdp: CdpSession): Promise<void> {
  const pt = (await cdp.evalJson(`(() => {
    const c = document.querySelector("canvas");
    const r = c.getBoundingClientRect();
    return { x: r.left + 220, y: r.top + 175 };
  })()`)) as { x: number; y: number };
  for (const count of [1, 2]) {
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: pt.x,
      y: pt.y,
      button: "left",
      clickCount: count,
    });
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: pt.x,
      y: pt.y,
      button: "left",
      clickCount: count,
    });
  }
  await delay(450);
  const activeState = (await cdp.evalJson(`({
    hasSandbox: Boolean(document.querySelector('iframe[data-widget-sandbox="w-hic"]')),
    insp: window.__canvasInspect ? window.__canvasInspect().widgets : null,
  })`)) as { hasSandbox: boolean; insp: unknown };
  assert.equal(
    activeState.hasSandbox,
    true,
    `Expected live sandbox iframe on dblclick: ${JSON.stringify(activeState)}`,
  );

  await cdp.evalJson(`(() => {
    const btn = document.querySelector("[data-widget-done]");
    if (btn) btn.click();
    return Boolean(btn);
  })()`);

  const widget = await pollRasterSnapshotReady(cdp);
  assert.ok(widget, "Expected real raster PNG/WebP snapshot (hasSnapshot=true, status=snapshot) after deactivation");
}

async function main(): Promise<void> {
  ensureHtmlInCanvasChromeEnv();
  const repoRoot = resolve(import.meta.dirname, "..");
  const stack = await startIsolatedStack(repoRoot);
  let cdp: CdpSession | null = null;
  try {
    await seedWidgetAndInk(stack.ownerUrl);
    const url = `${stack.webUrl}/?board=${encodeURIComponent(BOARD_ID)}`;
    cdp = await launchChromeSession({ url, width: VIEW_W, height: VIEW_H, dark: false });
    await waitForCanvasBoot(cdp, 15_000);
    const { greenPx, redPx } = await verifyRestingPixels(cdp);
    await verifyDeactivateRasterSnapshot(cdp);
    console.log(
      `PASS verify-html-in-canvas: greenPx=rgba(${greenPx.join(",")}), redInkOverWidget=rgba(${redPx.join(",")}), rasterSnapshot=ok`,
    );
  } finally {
    await cdp?.close();
    await stack.stop();
  }
}

await main();
