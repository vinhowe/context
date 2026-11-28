import { setTimeout as delay } from "node:timers/promises";
import type { CdpLike } from "./verify-canvas-3b.ts";

export interface Slice3CReport {
  alignedTopDeltaPx: number;
  copiedCardCountDelta: number;
  connectorLabel: string;
  mobileScrollWidth: number;
  mobileOverlaps: number;
}

async function waitForSelector(cdp: CdpLike, selector: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cdp.evalJson<boolean>(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for selector: ${selector}`);
}

async function verifyAlignTop(cdp: CdpLike): Promise<number> {
  await waitForSelector(cdp, "[data-align-controls]");
  await cdp.evalJson(`document.querySelector('[data-selection-action="align_top"]')?.click()`);
  await delay(150);
  const tops = await cdp.evalJson<number[]>(
    `[...document.querySelectorAll("[data-card-id]")].map((el) => el.getBoundingClientRect().top)`,
  );
  if (tops.length < 2) throw new Error(`Expected >= 2 cards for align check, found ${tops.length}`);
  const delta = Math.max(...tops) - Math.min(...tops);
  if (delta > 4) throw new Error(`Expected align_top to align card tops within 4px, got delta=${delta}`);
  return Math.round(delta * 100) / 100;
}

async function verifyClipboardPaste(cdp: CdpLike): Promise<number> {
  const before = await cdp.evalJson<number>(`document.querySelectorAll("[data-card-id]").length`);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "c", code: "KeyC", modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "c", code: "KeyC", modifiers: 2 });
  await delay(100);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "v", code: "KeyV", modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "v", code: "KeyV", modifiers: 2 });
  await delay(180);
  const after = await cdp.evalJson<number>(`document.querySelectorAll("[data-card-id]").length`);
  const delta = after - before;
  if (delta < 1) throw new Error(`Expected Ctrl+C/V to paste at least 1 card, before=${before} after=${after}`);
  return delta;
}

async function verifyConnectorLabel(cdp: CdpLike): Promise<string> {
  const boxes = await cdp.evalJson<{ left: number; right: number; top: number; bottom: number }[]>(
    `[...document.querySelectorAll("[data-card-id]")].map((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })`,
  );
  const a = boxes[0];
  const b = boxes[1];
  if (!a || !b) throw new Error("Need 2 cards to create labeled connector");
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", text: "a" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA" });
  await delay(80);
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: a.right,
    y: a.top + 16,
    button: "left",
    clickCount: 1,
  });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: b.left, y: b.top + 16, buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: b.left,
    y: b.top + 16,
    button: "left",
    clickCount: 1,
  });
  await delay(150);
  await waitForSelector(cdp, "[data-connector-edit-label]");
  await cdp.evalJson(`document.querySelector("[data-connector-edit-label]")?.click()`);
  await waitForSelector(cdp, "[data-connector-label-input]");
  await cdp.send("Input.insertText", { text: "RPC" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" });
  await waitForSelector(cdp, '[data-connector-label="RPC"]');
  return "RPC";
}

async function verifyMobileViewport(cdp: CdpLike): Promise<{ scrollWidth: number; overlaps: number }> {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await delay(200);
  const metrics = await cdp.evalJson<{ scrollWidth: number; overlaps: number }>(`(() => {
    const bars = [...document.querySelectorAll('[class*="fixed"] .rounded-panel')]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    let overlaps = 0;
    for (let i = 0; i < bars.length; i += 1) {
      for (let j = i + 1; j < bars.length; j += 1) {
        const a = bars[i], b = bars[j];
        if (!a || !b) continue;
        if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) overlaps += 1;
      }
    }
    return { scrollWidth: document.documentElement.scrollWidth, overlaps };
  })()`);
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await delay(150);
  if (metrics.scrollWidth > 390) throw new Error(`Mobile viewport overflow: scrollWidth=${metrics.scrollWidth}`);
  if (metrics.overlaps > 0) throw new Error(`Mobile chrome floating bars overlapped: count=${metrics.overlaps}`);
  return metrics;
}

/** Exercise Slice 3C: Multi-select align, structural clipboard copy/paste, connector label, and 390x844 mobile layout. */
export async function verifySlice3C(cdp: CdpLike): Promise<Slice3CReport> {
  const alignedTopDeltaPx = await verifyAlignTop(cdp);
  const copiedCardCountDelta = await verifyClipboardPaste(cdp);
  const connectorLabel = await verifyConnectorLabel(cdp);
  const mobile = await verifyMobileViewport(cdp);
  return {
    alignedTopDeltaPx,
    copiedCardCountDelta,
    connectorLabel,
    mobileScrollWidth: mobile.scrollWidth,
    mobileOverlaps: mobile.overlaps,
  };
}
