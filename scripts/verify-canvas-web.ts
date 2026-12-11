import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  type BrowserSession,
  dragMouse,
  launchBrowserSession,
  waitForAttached,
  waitForCanvasBoot,
} from "./e2e/browser.ts";
import { startIsolatedStack } from "./e2e/harness.ts";
import {
  checkCardRunsNoOverlap,
  type InspectCard,
  inspectViewport,
  queryInspectCards,
  queryInspectSections,
  sectionHeaderBox,
  selectionCount,
  waitForInspect,
  waitForInspectCards,
  waitForInspectConnectorHandle,
  waitForInspectConnectorLabel,
  waitForInspectSection,
  waitForInspectSelectionBox,
} from "./e2e/inspect.ts";

const SHOT_PATH = process.env.CANVAS_VERIFY_SHOT ?? "/tmp/canvas-web-verify.png";
const BOARD_ID = `verify-${Date.now()}`;
const SAMPLE_CARD =
  "# Card Verify\n\nWrite Markdown or $E = mc^2$ !\n\n$$\n\\begin{aligned}\na &= b + c \\\\\nx + y &= \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n\\end{aligned}\n$$";

interface OverlapReport {
  cardCount: number;
  runCount: number;
  hasScaleTransform: boolean;
  overlaps: string[];
}

async function waitForRestingCard(
  session: BrowserSession,
  pred: (c: InspectCard) => boolean = (c) => !c.isEditing,
  timeoutMs = 6000,
): Promise<InspectCard> {
  const ins = await waitForInspect(session, (v) => v.cards.some(pred), "resting inspected card", timeoutMs);
  const match = ins.cards.find(pred);
  if (!match) throw new Error("Timed out waiting for resting inspected card");
  return match;
}

async function verifyLivePreviewAndOverlap(session: BrowserSession): Promise<{
  liveMathWidgets: number;
  report: OverlapReport;
}> {
  const { page } = session;
  const clicked = await session.evalJson<boolean>(
    `(() => { const b = document.querySelector('[data-tool-button="card"]'); b?.click(); return Boolean(b); })()`,
  );
  if (!clicked) throw new Error("Card tool button not found");
  await delay(100);
  await page.mouse.click(480, 320);
  await waitForAttached(page, "[data-card-editor] .cm-content", 6000);

  await page.keyboard.press("Control+a");
  await page.keyboard.insertText(SAMPLE_CARD);
  await page.keyboard.press("ArrowUp");
  await delay(250);

  const liveMathWidgets = await session.evalJson<number>(`document.querySelectorAll("[data-live-math]").length`);
  if (liveMathWidgets < 1) {
    throw new Error(`Expected Obsidian Live Preview math widgets while editing, got ${liveMathWidgets}`);
  }

  await page.keyboard.press("Escape");
  await waitForRestingCard(session);
  await delay(300);

  const report = await checkCardRunsNoOverlap(session);
  if (report.hasScaleTransform)
    throw new Error("CardLayer must not use CSS scale() transform (causes zoom pixelation)");
  if (report.overlaps.length > 0) throw new Error(`Detected glyph overlaps: ${report.overlaps.join(", ")}`);
  return { liveMathWidgets, report };
}

async function verifyVimModeFlow(session: BrowserSession): Promise<string> {
  const { page } = session;
  // Toggle Vim mode via Command Palette (Ctrl+K -> "Toggle Vim Mode" -> Enter).
  await page.keyboard.press("Control+k");
  await waitForAttached(page, "input[placeholder]");
  await page.keyboard.insertText("vim");
  await delay(150);
  await page.keyboard.press("Enter");
  await delay(200);

  const firstCard = (await queryInspectCards(session))[0];
  if (!firstCard) throw new Error("Missing card for Vim mode flow");
  const center = { x: firstCard.left + firstCard.width * 0.5, y: firstCard.top + firstCard.height * 0.5 };
  await session.evalJson(
    `document.querySelector("canvas").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: ${center.x}, clientY: ${center.y} }))`,
  );
  await waitForAttached(page, "[data-vim-mode]");

  const initialMode = await session.evalJson<string>(
    `document.querySelector("[data-vim-mode]")?.dataset.vimMode ?? ""`,
  );
  if (initialMode !== "normal") throw new Error(`Expected Vim normal mode on open, got ${initialMode}`);

  // Press 'i' to enter insert mode, Escape -> back to normal (card stays open!), Escape -> closes card.
  await page.keyboard.press("i");
  await delay(150);
  const afterI = await session.evalJson<string>(`document.querySelector("[data-vim-mode]")?.dataset.vimMode ?? ""`);
  if (afterI !== "insert") throw new Error(`Expected Vim insert mode after 'i', got ${afterI}`);

  await page.keyboard.press("Escape");
  await delay(150);
  const afterFirstEsc = await session.evalJson<string>(
    `document.querySelector("[data-vim-mode]")?.dataset.vimMode ?? ""`,
  );
  if (afterFirstEsc !== "normal") throw new Error(`First Escape must drop to normal, got ${afterFirstEsc}`);

  await page.keyboard.press("Escape");
  await waitForRestingCard(session);
  return `${initialMode}->${afterI}->${afterFirstEsc}->closed`;
}

async function verifySelectAndLooseText(session: BrowserSession): Promise<{ handles: number; looseFont: string }> {
  const { page } = session;
  const firstCard = (await queryInspectCards(session))[0];
  if (!firstCard) throw new Error("Missing card for selection flow");
  const center = { x: firstCard.left + firstCard.width * 0.5, y: firstCard.top + firstCard.height * 0.5 };
  await page.mouse.click(center.x, center.y);
  const sel = await waitForInspectSelectionBox(session);
  const handles = sel.handles.length;
  if (handles !== 4) throw new Error(`Expected 4 corner resize handles, got ${handles}`);

  await waitForAttached(page, '[data-selection-bar] [data-selection-action="delete"]');

  await session.evalJson(
    `document.querySelector("canvas").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: ${center.x}, clientY: ${center.y} }))`,
  );
  await waitForAttached(page, '[data-canvas-context-menu] [data-context-action="edit.delete_selection"]');
  await page.keyboard.press("Escape");
  await delay(100);

  await page.keyboard.press("t");
  await delay(100);
  await page.mouse.click(110, 180);
  await waitForAttached(page, '[data-card-editor][data-card-chrome="loose"]');
  await page.keyboard.insertText("Loose IBM Plex Mono");
  await delay(120);
  await session.evalJson(`document.querySelector('[data-font-choice="mono"]')?.click()`);
  await delay(120);
  await page.keyboard.press("Escape");
  const looseCard = await waitForRestingCard(session, (c) => !c.isEditing && c.chrome === "loose" && c.font === "mono");
  await delay(200);
  return { handles, looseFont: looseCard.font };
}

async function verifySlice3B(session: BrowserSession) {
  const { page } = session;
  await page.keyboard.press("Shift+S");
  await delay(80);
  await dragMouse(page, [
    { x: 540, y: 120 },
    { x: 740, y: 280 },
    { x: 940, y: 460 },
  ]);
  const sec = await waitForInspectSection(session);
  await waitForAttached(page, "[data-section-inspector]", 5000);

  const pill = sectionHeaderBox(sec);
  const hdr = { x: pill.left + 20, y: pill.top + pill.height * 0.5 };
  await session.evalJson(
    `document.querySelector("canvas").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: ${hdr.x}, clientY: ${hdr.y} }))`,
  );
  await waitForAttached(page, "[data-section-title-input]", 5000);
  await page.keyboard.insertText("Architecture");
  await page.keyboard.press("Enter");
  await delay(150);

  const sectionTitle = (await queryInspectSections(session))[0]?.title ?? "";
  if (sectionTitle !== "Architecture")
    throw new Error(`Expected renamed section "Architecture", got "${sectionTitle}"`);

  const boxes = await queryInspectCards(session);
  const [a, b] = boxes;
  if (!a || !b) throw new Error(`Need at least 2 cards for connector verification, found ${boxes.length}`);
  await page.keyboard.press("a");
  await delay(80);
  const startPt = { x: a.left, y: (a.top + a.bottom) * 0.5 };
  const endPt = { x: b.right, y: (b.top + b.bottom) * 0.5 };
  await dragMouse(page, [startPt, { x: (startPt.x + endPt.x) * 0.5, y: (startPt.y + endPt.y) * 0.5 }, endPt]);
  await waitForInspectConnectorHandle(session, "start");
  await waitForAttached(page, "[data-connector-inspector]", 5000);

  const connHandles = (await inspectViewport(session)).selection.connectorHandles;
  const connectorBoundStart = connHandles.find((h) => h.kind === "start")?.bound === true;
  const connectorBoundEnd = connHandles.find((h) => h.kind === "end")?.bound === true;
  if (!connectorBoundStart || !connectorBoundEnd) {
    throw new Error(`Expected both connector ends bound, got start=${connectorBoundStart} end=${connectorBoundEnd}`);
  }

  const rs = await queryInspectCards(session);
  if (rs.length === 0) throw new Error("Need cards for lasso verification");
  const union = {
    minX: Math.min(...rs.map((r) => r.left)) - 18,
    minY: Math.min(...rs.map((r) => r.top)) - 18,
    maxX: Math.max(...rs.map((r) => r.right)) + 18,
    maxY: Math.max(...rs.map((r) => r.bottom)) + 18,
  };
  await page.keyboard.press("l");
  await delay(80);
  await dragMouse(page, [
    { x: union.minX, y: union.minY },
    { x: union.maxX, y: union.minY },
    { x: union.maxX, y: union.maxY },
    { x: union.minX, y: union.maxY },
    { x: union.minX, y: union.minY },
  ]);
  const lassoSelectedCount = selectionCount(await waitForInspectSelectionBox(session));
  if (lassoSelectedCount < 2) throw new Error(`Expected lasso to select >= 2 nodes, got ${lassoSelectedCount}`);

  await waitForAttached(page, '[data-selection-action="group"]', 5000);
  await session.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
  await waitForAttached(page, '[data-selection-action="ungroup"]', 5000);
  await delay(120);
  await session.evalJson(`document.querySelector('[data-selection-action="ungroup"]')?.click()`);
  await waitForAttached(page, '[data-selection-action="group"]', 5000);
  await delay(120);
  return { sectionTitle, connectorBoundStart, connectorBoundEnd, lassoSelectedCount, grouped: true };
}

async function verifySlice3C(session: BrowserSession) {
  const { page } = session;
  await waitForAttached(page, "[data-align-controls]", 5000);
  await session.evalJson(`document.querySelector('[data-selection-action="align_top"]')?.click()`);
  await delay(150);
  const tops = (await queryInspectCards(session)).map((c) => c.top);
  if (tops.length < 2) throw new Error(`Expected >= 2 cards for align check, found ${tops.length}`);
  const alignDelta = Math.max(...tops) - Math.min(...tops);
  if (alignDelta > 4) throw new Error(`Expected align_top to align card tops within 4px, got delta=${alignDelta}`);

  const before = (await queryInspectCards(session)).length;
  await page.keyboard.press("Control+c");
  await delay(100);
  await page.keyboard.press("Control+v");
  await delay(180);
  const copiedCardCountDelta = (await queryInspectCards(session)).length - before;
  if (copiedCardCountDelta < 1) {
    throw new Error(`Expected Ctrl+C/V to paste at least 1 card, delta=${copiedCardCountDelta}`);
  }

  const [a, b] = await queryInspectCards(session);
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

  const prev = page.viewportSize() ?? { width: 1024, height: 720 };
  await page.setViewportSize({ width: 390, height: 844 });
  await delay(200);
  const mobile = await session.evalJson<{ scrollWidth: number; overlaps: number }>(`(() => {
    const bars = [...document.querySelectorAll('[class*="fixed"] .rounded-panel')]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    let overlaps = 0;
    for (let i = 0; i < bars.length; i += 1) {
      for (let j = i + 1; j < bars.length; j += 1) {
        const x = bars[i], y = bars[j];
        if (!x || !y) continue;
        if (x.left < y.right && x.right > y.left && x.top < y.bottom && x.bottom > y.top) overlaps += 1;
      }
    }
    return { scrollWidth: document.documentElement.scrollWidth, overlaps };
  })()`);
  await page.setViewportSize(prev);
  await delay(150);
  if (mobile.scrollWidth > 390) throw new Error(`Mobile viewport overflow: scrollWidth=${mobile.scrollWidth}`);
  if (mobile.overlaps > 0) throw new Error(`Mobile chrome floating bars overlapped: count=${mobile.overlaps}`);

  return {
    alignedTopDeltaPx: Math.round(alignDelta * 100) / 100,
    copiedCardCountDelta,
    connectorLabel: "RPC",
    mobileScrollWidth: mobile.scrollWidth,
    mobileOverlaps: mobile.overlaps,
  };
}

async function runVerification(session: BrowserSession): Promise<void> {
  const { page } = session;
  await waitForCanvasBoot(session);
  await delay(300);

  const { liveMathWidgets, report } = await verifyLivePreviewAndOverlap(session);
  const selectReport = await verifySelectAndLooseText(session);
  const slice3b = await verifySlice3B(session);
  const slice3c = await verifySlice3C(session);
  await page.screenshot({ path: SHOT_PATH });

  const vimFlow = await verifyVimModeFlow(session);

  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForInspectCards(session, 2, 8000);
  await waitForInspectSection(session, "Architecture", 8000);
  await delay(500);
  const afterReload = await checkCardRunsNoOverlap(session);
  if (afterReload.cardCount < 2 || afterReload.runCount < 6) {
    throw new Error(`Nodes did not persist after reload: ${JSON.stringify(afterReload)}`);
  }
  if (session.errors.length > 0) {
    throw new Error(`Browser errors detected:\n${session.errors.join("\n")}`);
  }

  console.log(
    JSON.stringify({
      ok: true,
      board: BOARD_ID,
      liveMathWidgets,
      ...selectReport,
      ...slice3b,
      ...slice3c,
      vimFlow,
      cardRuns: report.runCount,
      overlaps: report.overlaps.length,
      persistedCardsAfterReload: afterReload.cardCount,
      persistedRunsAfterReload: afterReload.runCount,
      screenshot: SHOT_PATH,
    }),
  );
}

async function resolveTargetStack(): Promise<{ baseUrl: string; stop: () => Promise<void> }> {
  if (process.env.CANVAS_WEB_URL) {
    return { baseUrl: process.env.CANVAS_WEB_URL, stop: () => Promise.resolve() };
  }
  const repoRoot = resolve(import.meta.dirname, "..");
  const stack = await startIsolatedStack(repoRoot);
  return { baseUrl: stack.webUrl, stop: () => stack.stop() };
}

async function main(): Promise<void> {
  const { baseUrl, stop } = await resolveTargetStack();
  try {
    const session = await launchBrowserSession({
      url: `${baseUrl}/?board=${BOARD_ID}&guest=1`,
      width: 1024,
      height: 720,
      dark: true,
    });
    try {
      await runVerification(session);
    } finally {
      await session.close();
    }
  } finally {
    await stop();
  }
}

await main();
