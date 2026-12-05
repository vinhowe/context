import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { type BrowserSession, launchBrowserSession, waitForAttached, waitForCanvasBoot } from "./e2e/browser.ts";
import { startIsolatedStack } from "./e2e/harness.ts";
import {
  checkCardRunsNoOverlap,
  type InspectCard,
  queryInspectCards,
  waitForInspect,
  waitForInspectCards,
  waitForInspectSection,
  waitForInspectSelectionBox,
} from "./e2e/inspect.ts";
import { verifySlice3B } from "./verify-canvas-3b.ts";
import { verifySlice3C } from "./verify-canvas-3c.ts";

const DEFAULT_BASE_URL = "http://127.0.0.1:5175";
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
  try {
    const res = await fetch(`${DEFAULT_BASE_URL}/`, { signal: AbortSignal.timeout(500) });
    await res.body?.cancel();
    if (res.ok) return { baseUrl: DEFAULT_BASE_URL, stop: () => Promise.resolve() };
  } catch {
    // No external dev server running on 5175; spin up an isolated stack below.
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
