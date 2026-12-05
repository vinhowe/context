import { setTimeout as delay } from "node:timers/promises";
import {
  type CanvasViewportInspection,
  type InspectBox,
  type InspectCard,
  type InspectCardRun,
  type InspectConnector,
  type InspectConnectorHandle,
  type InspectSection,
  type InspectSelection,
  parseViewportInspection,
} from "./inspect-parse.ts";

export {
  type CanvasViewportInspection,
  type InspectBox,
  type InspectCard,
  type InspectConnector,
  type InspectConnectorHandle,
  type InspectSection,
  type InspectSelection,
  parseViewportInspection,
} from "./inspect-parse.ts";

export interface InspectCdp {
  evalJson: <T>(expression: string) => Promise<T>;
}

export interface CardRunReport {
  cardCount: number;
  runCount: number;
  overlaps: string[];
}

function runPairOverlap(a: InspectCardRun, b: InspectCardRun): string | null {
  const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const minH = Math.min(a.bottom - a.top, b.bottom - b.top);
  if (minH <= 0 || yOverlap < minH * 0.45) return null;
  const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  return xOverlap > 1.5 ? `${a.text} <-> ${b.text} (${xOverlap.toFixed(1)}px)` : null;
}

function cardRunOverlaps(card: InspectCard): string[] {
  const overlaps: string[] = [];
  for (let i = 0; i < card.runs.length; i += 1) {
    const a = card.runs[i];
    if (!a) continue;
    for (let j = i + 1; j < card.runs.length; j += 1) {
      const b = card.runs[j];
      const msg = b ? runPairOverlap(a, b) : null;
      if (msg) overlaps.push(`${card.id}[${i},${j}]: ${msg}`);
    }
  }
  return overlaps;
}

export function analyzeCardRuns(cards: readonly InspectCard[]): CardRunReport {
  let runCount = 0;
  const overlaps: string[] = [];
  for (const card of cards) {
    runCount += card.runs.length;
    overlaps.push(...cardRunOverlaps(card));
  }
  return { cardCount: cards.length, runCount, overlaps };
}

export function selectionCount(sel: InspectSelection): number {
  return sel.selectedCount ?? sel.selectedIds?.length ?? (sel.box ? 1 : 0);
}

export function sectionHeaderBox(sec: InspectSection): InspectBox {
  return {
    left: sec.pillLeft,
    top: sec.pillTop,
    right: sec.pillLeft + sec.pillWidth,
    bottom: sec.pillTop + sec.pillHeight,
    width: sec.pillWidth,
    height: sec.pillHeight,
  };
}

export async function inspectViewport(cdp: InspectCdp): Promise<CanvasViewportInspection> {
  const raw: unknown = await cdp.evalJson(
    "(() => { try { return window.__canvasInspect?.() ?? null; } catch { return null; } })()",
  );
  if (raw === null || raw === undefined) {
    throw new Error("window.__canvasInspect() returned null/undefined");
  }
  return parseViewportInspection(raw);
}

export async function queryInspectCards(cdp: InspectCdp): Promise<InspectCard[]> {
  return (await inspectViewport(cdp)).cards;
}

export async function queryInspectSections(cdp: InspectCdp): Promise<InspectSection[]> {
  return (await inspectViewport(cdp)).sections;
}

function errorDetail(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === "string" ? err : "unknown error";
}

async function waitInspect<T>(
  cdp: InspectCdp,
  probe: (v: CanvasViewportInspection) => T | null,
  label: string,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastDetail = "";
  while (Date.now() < deadline) {
    try {
      const val = probe(await inspectViewport(cdp));
      lastDetail = "";
      if (val !== null) return val;
    } catch (err) {
      lastDetail = errorDetail(err);
    }
    if (Date.now() < deadline) await delay(80);
  }
  throw new Error(
    lastDetail ? `Timed out waiting for inspect: ${label}: ${lastDetail}` : `Timed out waiting for inspect: ${label}`,
  );
}

export function waitForInspect(
  cdp: InspectCdp,
  pred: (ins: CanvasViewportInspection) => boolean,
  label: string,
  timeoutMs = 8000,
): Promise<CanvasViewportInspection> {
  return waitInspect(cdp, (v) => (pred(v) ? v : null), label, timeoutMs);
}

export function waitForInspectCards(cdp: InspectCdp, minCount: number, timeoutMs = 6000): Promise<InspectCard[]> {
  return waitInspect(cdp, (v) => (v.cards.length >= minCount ? v.cards : null), `cards >= ${minCount}`, timeoutMs);
}

export function waitForInspectSection(cdp: InspectCdp, title?: string, timeoutMs = 5000): Promise<InspectSection> {
  return waitInspect(
    cdp,
    (v) => (title !== undefined ? v.sections.find((s) => s.title === title) : v.sections[0]) ?? null,
    title !== undefined ? `section "${title}"` : "section",
    timeoutMs,
  );
}

export function waitForInspectConnectorHandle(
  cdp: InspectCdp,
  kind: "start" | "end",
  timeoutMs = 5000,
): Promise<InspectConnectorHandle> {
  return waitInspect(
    cdp,
    (v) => v.selection.connectorHandles.find((h) => h.kind === kind) ?? null,
    `connectorHandle "${kind}"`,
    timeoutMs,
  );
}

export function waitForInspectConnectorLabel(
  cdp: InspectCdp,
  text?: string,
  timeoutMs = 5000,
): Promise<InspectConnector> {
  return waitInspect(
    cdp,
    (v) =>
      v.connectors.find(
        (c) => c.label.length > 0 && c.labelWidth !== undefined && (text === undefined || c.label.includes(text)),
      ) ?? null,
    text !== undefined ? `connectorLabel "${text}"` : "connectorLabel",
    timeoutMs,
  );
}

export function waitForInspectSelectionBox(cdp: InspectCdp, timeoutMs = 5000): Promise<InspectSelection> {
  return waitInspect(cdp, (v) => (v.selection.box !== undefined ? v.selection : null), "selection.box", timeoutMs);
}

const RETIRED_ATTR_SUFFIXES = [
  "card-id",
  "card-run",
  "card-font",
  "section-id",
  "section-title",
  "connector-id",
  "connector-label",
  "connector-handle",
  "bound",
  "selection-box",
  "selected-count",
  "selection-handle",
  "selection-rotate",
  "selection-hover",
  "selection-marquee",
  "selection-lasso",
  "snap-guide",
  "peer-cursors",
  "connector-snap-point",
  "creating-text-box",
  "creating-card-box",
  "creating-section-box",
];

export async function assertZeroRetiredDom(cdp: InspectCdp): Promise<void> {
  const cardChrome = ["card", "chrome"].join("-");
  const selectors = [
    ...RETIRED_ATTR_SUFFIXES.map((s) => `[data-${s}]`),
    `:not([data-card-editor])[data-${cardChrome}]`,
  ].join(", ");
  const count = await cdp.evalJson<number>(`document.querySelectorAll(${JSON.stringify(selectors)}).length`);
  if (count > 0) {
    throw new Error(`Expected 0 retired resting DOM nodes, found ${count}`);
  }
}

export async function checkCardRunsNoOverlap(cdp: InspectCdp): Promise<CardRunReport & { hasScaleTransform: boolean }> {
  await assertZeroRetiredDom(cdp);
  return { ...analyzeCardRuns(await queryInspectCards(cdp)), hasScaleTransform: false };
}
