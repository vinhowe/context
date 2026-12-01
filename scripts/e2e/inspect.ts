import { setTimeout as delay } from "node:timers/promises";
import {
  type CanvasViewportInspection,
  type InspectBox,
  type InspectCard,
  type InspectCardRun,
  type InspectConnector,
  type InspectConnectorHandle,
  type InspectPoint,
  type InspectRect,
  type InspectSection,
  type InspectSelection,
  type InspectWidget,
  parseViewportInspection,
} from "./inspect-parse.ts";
import { assertOk, type CdpSession, isRecord } from "./types.ts";

export {
  type CanvasViewportInspection,
  type InspectBox,
  type InspectCard,
  type InspectConnector,
  type InspectConnectorHandle,
  type InspectPoint,
  type InspectRect,
  type InspectSection,
  type InspectSelection,
  type InspectWidget,
  parseViewportInspection,
} from "./inspect-parse.ts";

export type InspectCdp = Pick<CdpSession, "evalJson">;

export interface CardRunReport {
  cardCount: number;
  runCount: number;
  overlaps: string[];
}

export interface ZeroDomOpts {
  allowSectionInput?: boolean;
  allowConnectorInput?: boolean;
  allowActiveWidget?: boolean;
  allowCardEditor?: boolean;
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

export function checkCardRunsLayout(card: InspectCard): void {
  assertOk(card.width > 10 && card.height > 10, `Invalid card bounds for ${card.id}`);
  for (const run of card.runs) {
    assertOk(Number.isFinite(run.left) && Number.isFinite(run.top), `Non-finite run coords in ${card.id}`);
    assertOk(run.right >= run.left && run.bottom >= run.top, `Inverted run rect in ${card.id}`);
  }
  const report = analyzeCardRuns([card]);
  assertOk(report.overlaps.length === 0, `Overlapping runs in ${card.id}: ${report.overlaps.join("; ")}`);
}

export function cardText(card: InspectCard): string {
  return card.runs.map((r) => r.text).join(" ");
}

export function centerOf(rect: InspectRect): InspectPoint {
  return { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5 };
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

export function connectorLabelBox(conn: InspectConnector): InspectBox | null {
  if (
    conn.labelLeft === undefined ||
    conn.labelTop === undefined ||
    conn.labelWidth === undefined ||
    conn.labelHeight === undefined
  ) {
    return null;
  }
  return {
    left: conn.labelLeft,
    top: conn.labelTop,
    right: conn.labelLeft + conn.labelWidth,
    bottom: conn.labelTop + conn.labelHeight,
    width: conn.labelWidth,
    height: conn.labelHeight,
  };
}

export function widgetBox(widget: InspectWidget): InspectBox {
  return {
    left: widget.left,
    top: widget.top,
    right: widget.left + widget.width,
    bottom: widget.top + widget.height,
    width: widget.width,
    height: widget.height,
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

export async function queryInspectConnectors(cdp: InspectCdp): Promise<InspectConnector[]> {
  return (await inspectViewport(cdp)).connectors;
}

export async function queryLabeledConnectors(cdp: InspectCdp): Promise<InspectConnector[]> {
  return (await queryInspectConnectors(cdp)).filter((c) => c.label.length > 0 && c.labelWidth !== undefined);
}

export async function queryInspectWidgets(cdp: InspectCdp): Promise<InspectWidget[]> {
  return (await inspectViewport(cdp)).widgets;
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

export function waitForFontsLoaded(cdp: InspectCdp, minGen = 1): Promise<CanvasViewportInspection> {
  return waitForInspect(cdp, (ins) => ins.fontGeneration >= minGen, `fontGeneration >= ${minGen}`, 12_000);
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

export function waitForInspectWidget(
  cdp: InspectCdp,
  id: string,
  opts: { match?: (w: InspectWidget) => boolean; timeoutMs?: number; label?: string } = {},
): Promise<InspectWidget> {
  return waitInspect(
    cdp,
    (v) => v.widgets.find((w) => w.id === id && (opts.match === undefined || opts.match(w))) ?? null,
    opts.label ?? `widget "${id}"`,
    opts.timeoutMs ?? 5000,
  );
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

const RESTING_WIDGET_SELECTORS = [
  "[data-widget-id]",
  "[data-widget-snapshot]",
  "[data-widget-preview]",
  "[data-widget-fallback]",
];

export async function assertZeroRestingWidgetDom(cdp: InspectCdp): Promise<void> {
  const selectors = RESTING_WIDGET_SELECTORS.join(", ");
  const count = await cdp.evalJson<number>(`document.querySelectorAll(${JSON.stringify(selectors)}).length`);
  if (count !== 0) {
    throw new Error(`Expected 0 resting widget DOM nodes, found ${count}`);
  }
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

export async function assertZeroRestingDom(cdp: InspectCdp, opts: ZeroDomOpts = {}): Promise<void> {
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
