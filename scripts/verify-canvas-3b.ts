import { setTimeout as delay } from "node:timers/promises";
import { type BrowserSession, dragMouse, waitForAttached } from "./e2e/browser.ts";
import {
  inspectViewport,
  queryInspectCards,
  queryInspectSections,
  sectionHeaderBox,
  selectionCount,
  waitForInspectConnectorHandle,
  waitForInspectSection,
  waitForInspectSelectionBox,
} from "./e2e/inspect.ts";

export interface Slice3BReport {
  sectionTitle: string;
  connectorBoundStart: boolean;
  connectorBoundEnd: boolean;
  lassoSelectedCount: number;
  grouped: boolean;
}

async function verifySection(session: BrowserSession): Promise<string> {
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

  const title = (await queryInspectSections(session))[0]?.title ?? "";
  if (title !== "Architecture") throw new Error(`Expected renamed section "Architecture", got "${title}"`);
  return title;
}

async function verifyConnector(session: BrowserSession): Promise<{ start: boolean; end: boolean }> {
  const { page } = session;
  const boxes = await queryInspectCards(session);
  const a = boxes[0];
  const b = boxes[1];
  if (!a || !b) throw new Error(`Need at least 2 cards for connector verification, found ${boxes.length}`);

  await page.keyboard.press("a");
  await delay(80);

  const startPt = { x: a.left, y: (a.top + a.bottom) * 0.5 };
  const endPt = { x: b.right, y: (b.top + b.bottom) * 0.5 };
  await dragMouse(page, [startPt, { x: (startPt.x + endPt.x) * 0.5, y: (startPt.y + endPt.y) * 0.5 }, endPt]);
  await waitForInspectConnectorHandle(session, "start");
  await waitForAttached(page, "[data-connector-inspector]", 5000);

  const handles = (await inspectViewport(session)).selection.connectorHandles;
  const start = handles.find((h) => h.kind === "start")?.bound === true;
  const end = handles.find((h) => h.kind === "end")?.bound === true;
  if (!start || !end) throw new Error(`Expected both connector ends bound, got start=${start} end=${end}`);
  return { start, end };
}

async function verifyLassoAndGroup(session: BrowserSession): Promise<{ count: number; grouped: boolean }> {
  const { page } = session;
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
  const sel = await waitForInspectSelectionBox(session);
  const count = selectionCount(sel);
  if (count < 2) throw new Error(`Expected lasso to select >= 2 nodes, got ${count}`);

  await waitForAttached(page, '[data-selection-action="group"]', 5000);
  await session.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
  await waitForAttached(page, '[data-selection-action="ungroup"]', 5000);
  await delay(120);
  await session.evalJson(`document.querySelector('[data-selection-action="ungroup"]')?.click()`);
  await waitForAttached(page, '[data-selection-action="group"]', 5000);
  await delay(120);
  return { count, grouped: true };
}

/** Exercise Slice 3B: FigJam Section + inline rename, bound Elbow Connector, Freehand Lasso, and Group. */
export async function verifySlice3B(session: BrowserSession): Promise<Slice3BReport> {
  const sectionTitle = await verifySection(session);
  const conn = await verifyConnector(session);
  const lasso = await verifyLassoAndGroup(session);
  return {
    sectionTitle,
    connectorBoundStart: conn.start,
    connectorBoundEnd: conn.end,
    lassoSelectedCount: lasso.count,
    grouped: lasso.grouped,
  };
}
