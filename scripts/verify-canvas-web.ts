import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { verifySlice3B, waitForCanvasBoot } from "./verify-canvas-3b.ts";
import { verifySlice3C } from "./verify-canvas-3c.ts";

interface CdpSession {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  evalJson: <T>(expression: string) => Promise<T>;
  errors: string[];
  close: () => void;
}

const PORT = 9247;
const CHROME_BIN = process.env.CHROME_BIN ?? "/usr/local/bin/google-chrome";
const BASE_URL = process.env.CANVAS_WEB_URL ?? "http://127.0.0.1:5175";
const SHOT_PATH = process.env.CANVAS_VERIFY_SHOT ?? "/tmp/canvas-web-verify.png";
const BOARD_ID = `verify-${Date.now()}`;
const SAMPLE_CARD =
  "# Card Verify\n\nWrite Markdown or $E = mc^2$ !\n\n$$\n\\begin{aligned}\na &= b + c \\\\\nx + y &= \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n\\end{aligned}\n$$";

async function waitForPageTarget(port: number): Promise<string> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const tabs = (await res.json()) as { webSocketDebuggerUrl?: string; type?: string }[];
      const page = tabs.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      // Chrome is still starting up.
    }
    await delay(150);
  }
  throw new Error("Timed out waiting for headless Chrome DevTools endpoint");
}

async function connectCdp(wsUrl: string): Promise<CdpSession> {
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("CDP WebSocket failed")), { once: true });
  });
  let nextId = 1;
  const pending = new Map<number, (result: Record<string, unknown>) => void>();
  const errors: string[] = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(String(ev.data)) as {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: Record<string, unknown>;
    };
    if (msg.id !== undefined) {
      pending.get(msg.id)?.(msg.result ?? {});
      pending.delete(msg.id);
      return;
    }
    if (msg.method === "Runtime.exceptionThrown") errors.push(`exception: ${JSON.stringify(msg.params)}`);
    if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
      errors.push(`console.error: ${JSON.stringify(msg.params.args)}`);
    }
  });
  const send = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, 6000);
      pending.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evalJson = async <T>(expression: string): Promise<T> => {
    const res = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    return (res.result as { value?: T } | undefined)?.value as T;
  };
  return { send, evalJson, errors, close: () => ws.close() };
}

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

async function checkRenderedCardDom(cdp: CdpSession): Promise<OverlapReport> {
  return cdp.evalJson<OverlapReport>(`(() => {
    const cards = [...document.querySelectorAll("[data-card-id]")];
    const hasScaleTransform = cards.some((el) => getComputedStyle(el).transform.includes("scale") || el.style.transform.includes("scale("));
    const runs = [...document.querySelectorAll("[data-card-run]")].map((el) => {
      const r = el.getBoundingClientRect();
      return { text: el.textContent ?? "", kind: el.getAttribute("data-card-run") ?? "", left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
    const overlaps = [];
    for (let i = 0; i < runs.length; i += 1) {
      for (let j = i + 1; j < runs.length; j += 1) {
        const a = runs[i];
        const b = runs[j];
        const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        const minH = Math.min(a.bottom - a.top, b.bottom - b.top);
        if (minH <= 0 || yOverlap < minH * 0.45) continue;
        const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        if (xOverlap > 1.5) overlaps.push(a.text + " <-> " + b.text + " (" + xOverlap.toFixed(1) + "px)");
      }
    }
    return { cardCount: cards.length, runCount: runs.length, hasScaleTransform, overlaps };
  })()`);
}

async function verifyLivePreviewAndOverlap(cdp: CdpSession): Promise<{
  liveMathWidgets: number;
  report: OverlapReport;
}> {
  const clicked = await cdp.evalJson<boolean>(
    `(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.includes("New Card")); b?.click(); return Boolean(b); })()`,
  );
  if (!clicked) throw new Error("New Card button not found");
  await waitForSelector(cdp, "[data-card-id], [data-card-editor]");
  if (await cdp.evalJson<boolean>(`Boolean(document.querySelector("[data-card-editor]"))`)) {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
    await waitForSelector(cdp, "[data-card-id]");
  }
  await delay(200);

  const center = await cdp.evalJson<{ x: number; y: number }>(
    `(() => { const r = document.querySelector("[data-card-id]").getBoundingClientRect(); return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 }; })()`,
  );
  await cdp.evalJson(
    `document.querySelector("canvas").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: ${center.x}, clientY: ${center.y} }))`,
  );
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
  await waitForSelector(cdp, "[data-card-id]");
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

  const center = await cdp.evalJson<{ x: number; y: number }>(
    `(() => { const r = document.querySelector("[data-card-id]").getBoundingClientRect(); return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 }; })()`,
  );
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
  await waitForSelector(cdp, "[data-card-id]");
  return `${initialMode}->${afterI}->${afterFirstEsc}->closed`;
}

async function verifySelectAndLooseText(cdp: CdpSession): Promise<{ handles: number; looseFont: string }> {
  const center = await cdp.evalJson<{ x: number; y: number }>(
    `(() => { const r = document.querySelector("[data-card-id]").getBoundingClientRect(); return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 }; })()`,
  );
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
  await waitForSelector(cdp, "[data-selection-box]");
  const handles = await cdp.evalJson<number>(`document.querySelectorAll("[data-selection-handle]").length`);
  if (handles !== 8) throw new Error(`Expected 8 resize handles, got ${handles}`);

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
  await waitForSelector(cdp, '[data-card-chrome="loose"][data-card-font="mono"]');
  await delay(200);
  const looseFont = await cdp.evalJson<string>(
    `document.querySelector('[data-card-chrome="loose"]')?.getAttribute("data-card-font") ?? ""`,
  );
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
  await waitForSelector(cdp, "[data-card-id]", 8000);
  await waitForSelector(cdp, '[data-section-title="Architecture"]', 8000);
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

async function main(): Promise<void> {
  const proc = spawn(
    CHROME_BIN,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--force-dark-mode",
      "--window-size=1024,720",
      `--remote-debugging-port=${PORT}`,
      `${BASE_URL}/?board=${BOARD_ID}&guest=1`,
    ],
    { stdio: "ignore" },
  );

  try {
    const wsUrl = await waitForPageTarget(PORT);
    const cdp = await connectCdp(wsUrl);
    try {
      await runVerification(cdp);
    } finally {
      cdp.close();
    }
  } finally {
    proc.kill("SIGKILL");
  }
}

await main();
