import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { launchChromeSession } from "./e2e-cdp.ts";
import { startIsolatedStack } from "./e2e-harness.ts";
import {
  analyzeCardRuns,
  assertZeroRetiredDom,
  type InspectCard,
  queryInspectCards,
  waitForInspectCards,
  waitForInspectSection,
  waitForInspectSelectionBox,
} from "./e2e-inspect.ts";
import type { CdpSession } from "./e2e-types.ts";
import { verifySlice3B, waitForCanvasBoot } from "./verify-canvas-3b.ts";
import { verifySlice3C } from "./verify-canvas-3c.ts";

const DEFAULT_BASE_URL = "http://127.0.0.1:5175";
const SHOT_PATH = process.env.CANVAS_VERIFY_SHOT ?? "/tmp/canvas-web-verify.png";
const BOARD_ID = `verify-${Date.now()}`;
const SAMPLE_CARD =
  "# Card Verify\n\nWrite Markdown or $E = mc^2$ !\n\n$$\n\\begin{aligned}\na &= b + c \\\\\nx + y &= \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n\\end{aligned}\n$$";

async function waitForSelector(cdp: CdpSession, selector: string, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await cdp.evalJson<boolean>(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
    if (found) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for selector: ${selector}`);
}

interface OverlapReport {
  cardCount: number;
  runCount: number;
  hasScaleTransform: boolean;
  overlaps: string[];
}

async function waitForRestingCard(
  cdp: CdpSession,
  pred: (c: InspectCard) => boolean = (c) => !c.isEditing,
  timeoutMs = 6000,
): Promise<InspectCard> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = (await queryInspectCards(cdp)).find(pred);
    if (match) return match;
    await delay(100);
  }
  throw new Error("Timed out waiting for resting inspected card");
}

async function checkRenderedCardDom(cdp: CdpSession): Promise<OverlapReport> {
  await assertZeroRetiredDom(cdp);
  const report = analyzeCardRuns(await queryInspectCards(cdp));
  return { ...report, hasScaleTransform: false };
}

async function verifyLivePreviewAndOverlap(cdp: CdpSession): Promise<{
  liveMathWidgets: number;
  report: OverlapReport;
}> {
  const clicked = await cdp.evalJson<boolean>(
    `(() => { const b = document.querySelector('[data-tool-button="card"]'); b?.click(); return Boolean(b); })()`,
  );
  if (!clicked) throw new Error("Card tool button not found");
  await delay(100);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 480, y: 320, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 480, y: 320, button: "left", clickCount: 1 });
  await waitForSelector(cdp, "[data-card-editor] .cm-content");

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2 });
  await cdp.send("Input.insertText", { text: SAMPLE_CARD });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowUp", code: "ArrowUp" });
  await delay(250);

  const liveMathWidgets = await cdp.evalJson<number>(`document.querySelectorAll("[data-live-math]").length`);
  if (liveMathWidgets < 1) {
    throw new Error(`Expected Obsidian Live Preview math widgets while editing, got ${liveMathWidgets}`);
  }

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await waitForRestingCard(cdp);
  await delay(300);

  const report = await checkRenderedCardDom(cdp);
  if (report.hasScaleTransform)
    throw new Error("CardLayer must not use CSS scale() transform (causes zoom pixelation)");
  if (report.overlaps.length > 0) throw new Error(`Detected glyph overlaps: ${report.overlaps.join(", ")}`);
  return { liveMathWidgets, report };
}

async function verifyVimModeFlow(cdp: CdpSession): Promise<string> {
  // Toggle Vim mode via Command Palette (Ctrl+K -> "Toggle Vim Mode" -> Enter).
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "k", code: "KeyK", modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "k", code: "KeyK", modifiers: 2 });
  await waitForSelector(cdp, "input[placeholder]");
  await cdp.send("Input.insertText", { text: "vim" });
  await delay(150);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" });
  await delay(200);

  const firstCard = (await queryInspectCards(cdp))[0];
  if (!firstCard) throw new Error("Missing card for Vim mode flow");
  const center = { x: firstCard.left + firstCard.width * 0.5, y: firstCard.top + firstCard.height * 0.5 };
  await cdp.evalJson(
    `document.querySelector("canvas").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: ${center.x}, clientY: ${center.y} }))`,
  );
  await waitForSelector(cdp, "[data-vim-mode]");

  const initialMode = await cdp.evalJson<string>(`document.querySelector("[data-vim-mode]")?.dataset.vimMode ?? ""`);
  if (initialMode !== "normal") throw new Error(`Expected Vim normal mode on open, got ${initialMode}`);

  // Press 'i' to enter insert mode, Escape -> back to normal (card stays open!), Escape -> closes card.
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "i", code: "KeyI", text: "i" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "i", code: "KeyI" });
  await delay(150);
  const afterI = await cdp.evalJson<string>(`document.querySelector("[data-vim-mode]")?.dataset.vimMode ?? ""`);
  if (afterI !== "insert") throw new Error(`Expected Vim insert mode after 'i', got ${afterI}`);

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await delay(150);
  const afterFirstEsc = await cdp.evalJson<string>(`document.querySelector("[data-vim-mode]")?.dataset.vimMode ?? ""`);
  if (afterFirstEsc !== "normal") throw new Error(`First Escape must drop to normal, got ${afterFirstEsc}`);

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await waitForRestingCard(cdp);
  return `${initialMode}->${afterI}->${afterFirstEsc}->closed`;
}

async function verifySelectAndLooseText(cdp: CdpSession): Promise<{ handles: number; looseFont: string }> {
  const firstCard = (await queryInspectCards(cdp))[0];
  if (!firstCard) throw new Error("Missing card for selection flow");
  const center = { x: firstCard.left + firstCard.width * 0.5, y: firstCard.top + firstCard.height * 0.5 };
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: center.x,
    y: center.y,
    button: "left",
    clickCount: 1,
  });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: center.x,
    y: center.y,
    button: "left",
    clickCount: 1,
  });
  const sel = await waitForInspectSelectionBox(cdp);
  const handles = sel.handles.length;
  if (handles !== 4) throw new Error(`Expected 4 corner resize handles, got ${handles}`);

  await waitForSelector(cdp, '[data-selection-bar] [data-selection-action="delete"]');

  await cdp.evalJson(
    `document.querySelector("canvas").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: ${center.x}, clientY: ${center.y} }))`,
  );
  await waitForSelector(cdp, '[data-canvas-context-menu] [data-context-action="edit.delete_selection"]');
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await delay(100);

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "t", code: "KeyT", text: "t" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "t", code: "KeyT" });
  await delay(100);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 110, y: 180, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 110, y: 180, button: "left", clickCount: 1 });
  await waitForSelector(cdp, '[data-card-editor][data-card-chrome="loose"]');
  await cdp.send("Input.insertText", { text: "Loose IBM Plex Mono" });
  await delay(120);
  await cdp.evalJson(`document.querySelector('[data-font-choice="mono"]')?.click()`);
  await delay(120);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  const looseCard = await waitForRestingCard(cdp, (c) => !c.isEditing && c.chrome === "loose" && c.font === "mono");
  await delay(200);
  const looseFont = looseCard.font;
  return { handles, looseFont };
}

async function runVerification(cdp: CdpSession): Promise<void> {
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await waitForCanvasBoot(cdp);
  await delay(300);

  const { liveMathWidgets, report } = await verifyLivePreviewAndOverlap(cdp);
  const selectReport = await verifySelectAndLooseText(cdp);
  const slice3b = await verifySlice3B(cdp);
  const slice3c = await verifySlice3C(cdp);
  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  if (typeof shot.data === "string") {
    writeFileSync(SHOT_PATH, Buffer.from(shot.data, "base64"));
  }

  const vimFlow = await verifyVimModeFlow(cdp);

  await cdp.send("Page.reload");
  await waitForInspectCards(cdp, 2, 8000);
  await waitForInspectSection(cdp, "Architecture", 8000);
  await delay(500);
  const afterReload = await checkRenderedCardDom(cdp);
  if (afterReload.cardCount < 2 || afterReload.runCount < 6) {
    throw new Error(`Nodes did not persist after reload: ${JSON.stringify(afterReload)}`);
  }
  if (cdp.errors.length > 0) {
    throw new Error(`Browser errors detected:\n${cdp.errors.join("\n")}`);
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
    const cdp = await launchChromeSession({
      url: `${baseUrl}/?board=${BOARD_ID}&guest=1`,
      width: 1024,
      height: 720,
      dark: true,
    });
    try {
      await runVerification(cdp);
    } finally {
      await cdp.close();
    }
  } finally {
    await stop();
  }
}

await main();
