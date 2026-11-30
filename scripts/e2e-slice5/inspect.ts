import { setTimeout as delay } from "node:timers/promises";
import { reloadAndWaitCanvas, waitForCanvasBoot, waitForCondition, waitForSelector } from "../e2e-cdp.ts";
import { clickAt, dblClickCanvas, insertText, pressKey } from "../e2e-cdp-input.ts";
import { assertNoBrowserErrors } from "../e2e-page-ops.ts";
import { assertOk, type CdpSession, isRecord, type PageLaunchOpts, type TestContext } from "../e2e-types.ts";
import { parseCanvasViewportInspection } from "./inspect-parse.ts";
import { type CanvasViewportInspection, type InspectCard, type InspectRect } from "./types.ts";

export interface ZeroDomOpts {
  allowSectionInput?: boolean;
  allowConnectorInput?: boolean;
  allowActiveWidget?: boolean;
  allowCardEditor?: boolean;
}

export async function readInspect(cdp: CdpSession): Promise<CanvasViewportInspection> {
  const raw = await cdp.evalJson<unknown>(
    `(() => {
      if (typeof window.__canvasInspect !== "function") {
        throw new Error("window.__canvasInspect hook is not mounted");
      }
      return window.__canvasInspect();
    })()`,
  );
  return parseCanvasViewportInspection(raw);
}

export async function waitForInspect(
  cdp: CdpSession,
  pred: (ins: CanvasViewportInspection) => boolean,
  label: string,
  timeoutMs = 8000,
): Promise<CanvasViewportInspection> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const cur = await readInspect(cdp);
      if (pred(cur)) return cur;
      lastErr = undefined;
    } catch (err) {
      lastErr = err;
    }
    await delay(80);
  }
  const detail = lastErr instanceof Error ? ` (${lastErr.message})` : "";
  throw new Error(`Timed out waiting for condition: ${label}${detail}`);
}

export async function waitForFontsLoaded(cdp: CdpSession, minGen = 1): Promise<CanvasViewportInspection> {
  return waitForInspect(cdp, (ins) => ins.fontGeneration >= minGen, `fontGeneration >= ${minGen}`, 12_000);
}

const RESTING_DOM_SELECTORS = [
  "[data-card-id]",
  "[data-card-run]",
  "[data-section-id]",
  "[data-connector-id]",
  "[data-selection-hover]",
  "[data-selection-box]",
  "[data-selection-handle]",
  "[data-selection-rotate]",
  "[data-selection-marquee]",
  "[data-creating-text-box]",
  "[data-creating-card-box]",
  "[data-creating-section-box]",
  "[data-selection-lasso]",
  "[data-connector-handle]",
  "[data-connector-snap-point]",
  "[data-snap-guide]",
  "[data-peer-cursor]",
  "[data-widget-snapshot]",
  "[data-widget-preview]",
  "[data-widget-fallback]",
] as const;

function assertActiveDomCounts(counts: Record<string, number>, opts: ZeroDomOpts): void {
  if (!opts.allowSectionInput) assertOk((counts.sectionInputs ?? 0) === 0, "Unexpected section title input");
  if (!opts.allowConnectorInput) assertOk((counts.connectorInputs ?? 0) === 0, "Unexpected connector label input");
  if (!opts.allowCardEditor) assertOk((counts.cardEditors ?? 0) === 0, "Unexpected active card editor");
  const maxIframes = opts.allowActiveWidget ? 1 : 0;
  assertOk((counts.iframes ?? 0) <= maxIframes, `Unexpected iframe count: ${counts.iframes}`);
  assertOk((counts.srApp ?? 0) === 1, "Missing .sr-only[role='application'] ARIA container");
}

export async function assertZeroRestingDom(cdp: CdpSession, opts: ZeroDomOpts = {}): Promise<void> {
  const counts = await cdp.evalJson<Record<string, number>>(
    `(() => {
      const sels = ${JSON.stringify(RESTING_DOM_SELECTORS)};
      const out = {};
      for (const s of sels) out[s] = document.querySelectorAll(s).length;
      out.sectionInputs = document.querySelectorAll("[data-section-title-input]").length;
      out.connectorInputs = document.querySelectorAll("[data-connector-label-input]").length;
      out.cardEditors = document.querySelectorAll("[data-card-editor]").length;
      out.iframes = document.querySelectorAll("iframe").length;
      out.srApp = document.querySelectorAll('.sr-only[role="application"]').length;
      return out;
    })()`,
    (v): v is Record<string, number> => isRecord(v),
  );
  for (const sel of RESTING_DOM_SELECTORS) {
    assertOk((counts[sel] ?? 0) === 0, `Expected 0 resting DOM nodes for ${sel}, got ${counts[sel]}`);
  }
  assertActiveDomCounts(counts, opts);
}

async function assertNoWebGpuError(cdp: CdpSession): Promise<void> {
  const alertCount = await cdp.evalJson<number>(`document.querySelectorAll('[role="alertdialog"]').length`);
  assertOk(alertCount === 0, `Unexpected alertdialog rendered (count=${alertCount})`);
  assertNoBrowserErrors(cdp);
}

export async function setEmulatedTheme(cdp: CdpSession, theme: "light" | "dark"): Promise<void> {
  await cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: theme }],
  });
  await delay(200);
}

export async function openSlice5Board(
  ctx: TestContext,
  boardId: string,
  opts: PageLaunchOpts = {},
): Promise<CdpSession> {
  const url = opts.url ?? `${ctx.webUrl}/?board=${encodeURIComponent(boardId)}`;
  const cdp = await ctx.openPage({ ...opts, url });
  try {
    await waitForCanvasBoot(cdp);
    await waitForFontsLoaded(cdp, 1);
    await assertNoWebGpuError(cdp);
    return cdp;
  } catch (err) {
    await cdp.close();
    throw err;
  }
}

export async function navigateSlice5Board(cdp: CdpSession, url: string): Promise<void> {
  await cdp.evalJson(`(() => { window.__slice5Nav = true; return true; })()`);
  await cdp.send("Page.navigate", { url });
  await waitForCondition(() => cdp.evalJson<boolean>(`window.__slice5Nav !== true`), "page navigation", 8000, 50);
  await waitForCanvasBoot(cdp);
  await waitForFontsLoaded(cdp, 1);
  await assertNoWebGpuError(cdp);
}

export async function createCardOnCanvas(
  cdp: CdpSession,
  opts: { text?: string; tool?: "card" | "text"; x?: number; y?: number } = {},
): Promise<InspectCard> {
  const before = (await readInspect(cdp)).cards.map((c) => c.id);
  const tool = opts.tool ?? "card";
  const key = tool === "text" ? "t" : "s";
  const code = tool === "text" ? "KeyT" : "KeyS";
  await pressKey(cdp, key, code);
  const off = (before.length % 5) * 32;
  await clickAt(cdp, opts.x ?? 460 + off, opts.y ?? 300 + off);
  await waitForSelector(cdp, "[data-card-editor] .cm-content", 5000);
  if (opts.text !== undefined && opts.text.length > 0) {
    await insertText(cdp, opts.text);
    await delay(100);
  }
  await pressKey(cdp, "Escape", "Escape");
  await pressKey(cdp, "v", "KeyV");
  const ins = await waitForInspect(
    cdp,
    (cur) => cur.cards.some((c) => !before.includes(c.id)),
    "new card in __canvasInspect",
  );
  const created = ins.cards.find((c) => !before.includes(c.id));
  if (!created) throw new Error("Newly created card missing from __canvasInspect");
  return created;
}

export async function editCardTextViaDblClick(cdp: CdpSession, card: InspectCard, text: string): Promise<InspectCard> {
  await pressKey(cdp, "v", "KeyV");
  await dblClickCanvas(cdp, card.left + card.width * 0.5, card.top + card.height * 0.5);
  await waitForSelector(cdp, "[data-card-editor] .cm-content", 5000);
  await insertText(cdp, text);
  await pressKey(cdp, "Escape", "Escape");
  const ins = await waitForInspect(
    cdp,
    (cur) => cur.cards.some((c) => c.id === card.id && !c.isEditing),
    "card exit edit",
  );
  const updated = ins.cards.find((c) => c.id === card.id);
  if (!updated) throw new Error(`Card ${card.id} disappeared after edit`);
  return updated;
}

export function checkCardRunsLayout(card: InspectCard): void {
  assertOk(card.width > 10 && card.height > 10, `Invalid card bounds for ${card.id}`);
  for (let i = 0; i < card.runs.length; i++) {
    const a = card.runs[i];
    if (!a) continue;
    assertOk(Number.isFinite(a.left) && Number.isFinite(a.top), `Non-finite run coords in ${card.id}`);
    assertOk(a.right >= a.left && a.bottom >= a.top, `Inverted run rect in ${card.id}`);
    for (let j = i + 1; j < card.runs.length; j++) {
      const b = card.runs[j];
      if (!b) continue;
      const yOv = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const minH = Math.min(a.bottom - a.top, b.bottom - b.top);
      if (minH <= 0 || yOv < minH * 0.45) continue;
      const xOv = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      assertOk(xOv <= 1.5, `Overlapping runs in ${card.id}: "${a.text}" <-> "${b.text}"`);
    }
  }
}

export async function tryCreateLooseTextAndExit(
  cdp: CdpSession,
  opts: { text?: string; x?: number; y?: number } = {},
): Promise<void> {
  await pressKey(cdp, "t", "KeyT");
  await clickAt(cdp, opts.x ?? 460, opts.y ?? 300);
  await waitForSelector(cdp, "[data-card-editor] .cm-content", 5000);
  if (opts.text !== undefined && opts.text.length > 0) {
    await insertText(cdp, opts.text);
    await delay(100);
  }
  await pressKey(cdp, "Escape", "Escape");
  await waitForCondition(
    () => cdp.evalJson<boolean>(`document.querySelectorAll("[data-card-editor]").length === 0`),
    "loose text editor unmount",
    5000,
  );
  await pressKey(cdp, "v", "KeyV");
}

export async function reloadOfflineBlobCheck(cdp: CdpSession): Promise<{ fetchHits: number; resourceHits: number }> {
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs", { urls: ["*/api/blobs/*"] });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      window.__blobNetHits = 0;
      const orig = window.fetch.bind(window);
      window.fetch = (...args) => {
        const u = String(typeof args[0] === "string" ? args[0] : (args[0]?.url ?? ""));
        if (u.includes("/api/blobs/")) window.__blobNetHits += 1;
        return orig(...args);
      };
    })();`,
  });
  await reloadAndWaitCanvas(cdp);
  const fetchHits = await cdp.evalJson<number>(`Number(window.__blobNetHits ?? 0)`);
  const resourceHits = await cdp.evalJson<number>(
    `performance.getEntriesByType("resource").filter((e) => e.name.includes("/api/blobs/")).length`,
  );
  return { fetchHits, resourceHits };
}

export function centerOf(rect: InspectRect): { x: number; y: number } {
  return { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5 };
}
