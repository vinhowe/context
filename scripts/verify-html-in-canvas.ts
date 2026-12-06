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
import { type BrowserSession, launchBrowserSession, waitForCanvasBoot } from "./e2e/browser.ts";
import { seedBoardNodes, startIsolatedStack } from "./e2e/harness.ts";
import { decodePngRgba } from "./lib/png-diff.ts";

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
  await seedBoardNodes(serverUrl, BOARD_ID, "HTML-in-Canvas E2E", nodes);
}

async function waitForDrawableIframe(session: BrowserSession): Promise<Record<string, unknown>> {
  let domCheck: Record<string, unknown> = {};
  for (let i = 0; i < 40; i++) {
    domCheck = await session.evalJson<Record<string, unknown>>(`(() => {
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
    })()`);
    if (domCheck.hasIframe) return domCheck;
    await delay(100);
  }
  return domCheck;
}

async function verifyRestingPixels(session: BrowserSession): Promise<{ greenPx: number[]; redPx: number[] }> {
  const domCheck = await waitForDrawableIframe(session);
  assert.equal(domCheck.contentAttr, "drawable", `Expected content=drawable, got ${JSON.stringify(domCheck)}`);
  assert.equal(domCheck.hasIframe, true, "Expected pooled scriptless iframe child inside <canvas>");
  assert.equal(domCheck.drawableAttr, true, "Expected drawable attribute on widget iframe");
  assert.equal(domCheck.sandboxAttr, "allow-same-origin", "Resting iframe must be scriptless allow-same-origin");
  assert.equal(domCheck.inertAttr, true, "Resting iframe must be inert");
  assert.equal(domCheck.xssFlag, false, "Resting widget must NEVER execute script into parent");

  await delay(400);
  const png = decodePngRgba(await session.page.screenshot());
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

async function pollRasterSnapshotReady(session: BrowserSession): Promise<Record<string, unknown> | null> {
  for (let i = 0; i < 30; i++) {
    const widget = await session.evalJson<Record<string, unknown> | null>(`(() => {
      const insp = window.__canvasInspect ? window.__canvasInspect() : null;
      return insp && Array.isArray(insp.widgets) ? insp.widgets.find((w) => w.id === "w-hic") ?? null : null;
    })()`);
    if (widget?.hasSnapshot === true && widget.status === "snapshot") return widget;
    await delay(150);
  }
  return null;
}

async function verifyDeactivateRasterSnapshot(session: BrowserSession): Promise<void> {
  const pt = await session.evalJson<{ x: number; y: number }>(`(() => {
    const c = document.querySelector("canvas");
    const r = c.getBoundingClientRect();
    return { x: r.left + 220, y: r.top + 175 };
  })()`);
  await session.page.mouse.dblclick(pt.x, pt.y);
  await delay(450);
  const activeState = await session.evalJson<{ hasSandbox: boolean; insp: unknown }>(`({
    hasSandbox: Boolean(document.querySelector('iframe[data-widget-sandbox="w-hic"]')),
    insp: window.__canvasInspect ? window.__canvasInspect().widgets : null,
  })`);
  assert.equal(
    activeState.hasSandbox,
    true,
    `Expected live sandbox iframe on dblclick: ${JSON.stringify(activeState)}`,
  );

  await session.evalJson(`(() => {
    const btn = document.querySelector("[data-widget-done]");
    if (btn) btn.click();
    return Boolean(btn);
  })()`);

  const widget = await pollRasterSnapshotReady(session);
  assert.ok(widget, "Expected real raster PNG/WebP snapshot (hasSnapshot=true, status=snapshot) after deactivation");
}

async function main(): Promise<void> {
  ensureHtmlInCanvasChromeEnv();
  const repoRoot = resolve(import.meta.dirname, "..");
  const stack = await startIsolatedStack(repoRoot);
  let session: BrowserSession | null = null;
  try {
    await seedWidgetAndInk(stack.ownerUrl);
    const url = `${stack.webUrl}/?board=${encodeURIComponent(BOARD_ID)}`;
    session = await launchBrowserSession({ url, width: VIEW_W, height: VIEW_H, dpr: 1, dark: false });
    await waitForCanvasBoot(session, 15_000);
    const { greenPx, redPx } = await verifyRestingPixels(session);
    await verifyDeactivateRasterSnapshot(session);
    console.log(
      `PASS verify-html-in-canvas: greenPx=rgba(${greenPx.join(",")}), redInkOverWidget=rgba(${redPx.join(",")}), rasterSnapshot=ok`,
    );
  } finally {
    await session?.close();
    await stack.stop();
  }
}

await main();
