import { setTimeout as delay } from "node:timers/promises";
import { waitForSelector } from "./e2e/cdp.ts";
import { dragMouse } from "./e2e/cdp-input.ts";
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
import type { CdpSession } from "./e2e/types.ts";

export interface Slice3BReport {
  sectionTitle: string;
  connectorBoundStart: boolean;
  connectorBoundEnd: boolean;
  lassoSelectedCount: number;
  grouped: boolean;
}

async function verifySection(cdp: CdpSession): Promise<string> {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "S", code: "KeyS", modifiers: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "S", code: "KeyS", modifiers: 8 });
  await delay(80);
  await dragMouse(cdp, [
    { x: 540, y: 120 },
    { x: 740, y: 280 },
    { x: 940, y: 460 },
  ]);
  const sec = await waitForInspectSection(cdp);
  await waitForSelector(cdp, "[data-section-inspector]", 5000);

  const pill = sectionHeaderBox(sec);
  const hdr = { x: pill.left + 20, y: pill.top + pill.height * 0.5 };
  await cdp.evalJson(
    `document.querySelector("canvas").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: ${hdr.x}, clientY: ${hdr.y} }))`,
  );
  await waitForSelector(cdp, "[data-section-title-input]", 5000);
  await cdp.send("Input.insertText", { text: "Architecture" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" });
  await delay(150);

  const title = (await queryInspectSections(cdp))[0]?.title ?? "";
  if (title !== "Architecture") throw new Error(`Expected renamed section "Architecture", got "${title}"`);
  return title;
}

async function verifyConnector(cdp: CdpSession): Promise<{ start: boolean; end: boolean }> {
  const boxes = await queryInspectCards(cdp);
  const a = boxes[0];
  const b = boxes[1];
  if (!a || !b) throw new Error(`Need at least 2 cards for connector verification, found ${boxes.length}`);

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", text: "a" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA" });
  await delay(80);

  const startPt = { x: a.left, y: (a.top + a.bottom) * 0.5 };
  const endPt = { x: b.right, y: (b.top + b.bottom) * 0.5 };
  await dragMouse(cdp, [startPt, { x: (startPt.x + endPt.x) * 0.5, y: (startPt.y + endPt.y) * 0.5 }, endPt]);
  await waitForInspectConnectorHandle(cdp, "start");
  await waitForSelector(cdp, "[data-connector-inspector]", 5000);

  const handles = (await inspectViewport(cdp)).selection.connectorHandles;
  const start = handles.find((h) => h.kind === "start")?.bound === true;
  const end = handles.find((h) => h.kind === "end")?.bound === true;
  if (!start || !end) throw new Error(`Expected both connector ends bound, got start=${start} end=${end}`);
  return { start, end };
}

async function verifyLassoAndGroup(cdp: CdpSession): Promise<{ count: number; grouped: boolean }> {
  const rs = await queryInspectCards(cdp);
  if (rs.length === 0) throw new Error("Need cards for lasso verification");
  const union = {
    minX: Math.min(...rs.map((r) => r.left)) - 18,
    minY: Math.min(...rs.map((r) => r.top)) - 18,
    maxX: Math.max(...rs.map((r) => r.right)) + 18,
    maxY: Math.max(...rs.map((r) => r.bottom)) + 18,
  };
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "l", code: "KeyL", text: "l" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "l", code: "KeyL" });
  await delay(80);
  await dragMouse(cdp, [
    { x: union.minX, y: union.minY },
    { x: union.maxX, y: union.minY },
    { x: union.maxX, y: union.maxY },
    { x: union.minX, y: union.maxY },
    { x: union.minX, y: union.minY },
  ]);
  const sel = await waitForInspectSelectionBox(cdp);
  const count = selectionCount(sel);
  if (count < 2) throw new Error(`Expected lasso to select >= 2 nodes, got ${count}`);

  await waitForSelector(cdp, '[data-selection-action="group"]', 5000);
  await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
  await waitForSelector(cdp, '[data-selection-action="ungroup"]', 5000);
  await delay(120);
  await cdp.evalJson(`document.querySelector('[data-selection-action="ungroup"]')?.click()`);
  await waitForSelector(cdp, '[data-selection-action="group"]', 5000);
  await delay(120);
  return { count, grouped: true };
}

/** Exercise Slice 3B: FigJam Section + inline rename, bound Elbow Connector, Freehand Lasso, and Group. */
export async function verifySlice3B(cdp: CdpSession): Promise<Slice3BReport> {
  const sectionTitle = await verifySection(cdp);
  const conn = await verifyConnector(cdp);
  const lasso = await verifyLassoAndGroup(cdp);
  return {
    sectionTitle,
    connectorBoundStart: conn.start,
    connectorBoundEnd: conn.end,
    lassoSelectedCount: lasso.count,
    grouped: lasso.grouped,
  };
}
