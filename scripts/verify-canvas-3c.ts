import { setTimeout as delay } from "node:timers/promises";
import { type BrowserSession, dragMouse, waitForAttached } from "./e2e/browser.ts";
import { queryInspectCards, waitForInspectConnectorLabel } from "./e2e/inspect.ts";

export interface Slice3CReport {
  alignedTopDeltaPx: number;
  copiedCardCountDelta: number;
  connectorLabel: string;
  mobileScrollWidth: number;
  mobileOverlaps: number;
}

async function verifyAlignTop(session: BrowserSession): Promise<number> {
  await waitForAttached(session.page, "[data-align-controls]", 5000);
  await session.evalJson(`document.querySelector('[data-selection-action="align_top"]')?.click()`);
  await delay(150);
  const tops = (await queryInspectCards(session)).map((c) => c.top);
  if (tops.length < 2) throw new Error(`Expected >= 2 cards for align check, found ${tops.length}`);
  const delta = Math.max(...tops) - Math.min(...tops);
  if (delta > 4) throw new Error(`Expected align_top to align card tops within 4px, got delta=${delta}`);
  return Math.round(delta * 100) / 100;
}

async function verifyClipboardPaste(session: BrowserSession): Promise<number> {
  const { page } = session;
  const before = (await queryInspectCards(session)).length;
  await page.keyboard.press("Control+c");
  await delay(100);
  await page.keyboard.press("Control+v");
  await delay(180);
  const after = (await queryInspectCards(session)).length;
  const delta = after - before;
  if (delta < 1) throw new Error(`Expected Ctrl+C/V to paste at least 1 card, before=${before} after=${after}`);
  return delta;
}

async function verifyConnectorLabel(session: BrowserSession): Promise<string> {
  const { page } = session;
  const boxes = await queryInspectCards(session);
  const a = boxes[0];
  const b = boxes[1];
  if (!a || !b) throw new Error("Need 2 cards to create labeled connector");
  await page.keyboard.press("a");
  await delay(80);
  await dragMouse(page, [
    { x: a.right, y: a.top + 16 },
    { x: b.left, y: b.top + 16 },
  ]);
  await delay(50);
  await waitForAttached(page, "[data-connector-edit-label]", 5000);
  await session.evalJson(`document.querySelector("[data-connector-edit-label]")?.click()`);
  await waitForAttached(page, "[data-connector-label-input]", 5000);
  await page.keyboard.insertText("RPC");
  await page.keyboard.press("Enter");
  await waitForInspectConnectorLabel(session, "RPC");
  return "RPC";
}

async function verifyMobileViewport(session: BrowserSession): Promise<{ scrollWidth: number; overlaps: number }> {
  const { page } = session;
  const prev = page.viewportSize() ?? { width: 1024, height: 720 };
  await page.setViewportSize({ width: 390, height: 844 });
  await delay(200);
  const metrics = await session.evalJson<{ scrollWidth: number; overlaps: number }>(`(() => {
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
  await page.setViewportSize(prev);
  await delay(150);
  if (metrics.scrollWidth > 390) throw new Error(`Mobile viewport overflow: scrollWidth=${metrics.scrollWidth}`);
  if (metrics.overlaps > 0) throw new Error(`Mobile chrome floating bars overlapped: count=${metrics.overlaps}`);
  return metrics;
}

/** Exercise Slice 3C: Multi-select align, structural clipboard copy/paste, connector label, and 390x844 mobile layout. */
export async function verifySlice3C(session: BrowserSession): Promise<Slice3CReport> {
  const alignedTopDeltaPx = await verifyAlignTop(session);
  const copiedCardCountDelta = await verifyClipboardPaste(session);
  const connectorLabel = await verifyConnectorLabel(session);
  const mobile = await verifyMobileViewport(session);
  return {
    alignedTopDeltaPx,
    copiedCardCountDelta,
    connectorLabel,
    mobileScrollWidth: mobile.scrollWidth,
    mobileOverlaps: mobile.overlaps,
  };
}
