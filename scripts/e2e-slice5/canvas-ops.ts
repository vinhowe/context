import { setTimeout as delay } from "node:timers/promises";
import { captureScreenshot, waitForSelector } from "../e2e-cdp.ts";
import { CDP_MOD, clickAt, dblClickCanvas, dragMouse, insertText, pressKey, queryBoxes } from "../e2e-cdp-input.ts";
import { mcpToolCall } from "../e2e-clients.ts";
import { getMcpSemanticTree } from "../e2e-page-ops.ts";
import { assertOk, type CdpSession } from "../e2e-types.ts";
import { centerOf, readInspect, waitForInspect } from "./inspect.ts";
import { type DecodedPng, decodePngFile } from "./png-assert.ts";
import { type InspectCard, type InspectConnector, type InspectRect, type InspectSection } from "./types.ts";

export async function selectRectCenter(cdp: CdpSession, rect: InspectRect, mods = 0): Promise<void> {
  const c = centerOf(rect);
  await clickAt(cdp, c.x, c.y, mods);
  await delay(80);
}

export async function clickFontChoice(cdp: CdpSession, voice: string): Promise<void> {
  await waitForSelector(cdp, `[data-font-choice="${voice}"]`);
  const ok = await cdp.evalJson<boolean>(
    `(() => { const b = document.querySelector('[data-font-choice="${voice}"]'); if (!b) return false; b.click(); return true; })()`,
  );
  assertOk(ok, `Font button missing: ${voice}`);
  await delay(120);
}

export async function clickSelectionAction(cdp: CdpSession, action: string): Promise<void> {
  await waitForSelector(cdp, `[data-selection-action="${action}"]`);
  const ok = await cdp.evalJson<boolean>(
    `(() => { const b = document.querySelector('[data-selection-action="${action}"]'); if (!b) return false; b.click(); return true; })()`,
  );
  assertOk(ok, `Selection action missing: ${action}`);
  await delay(120);
}

export async function toggleLockHotkey(cdp: CdpSession): Promise<void> {
  await pressKey(cdp, "l", "KeyL", CDP_MOD.CTRL | CDP_MOD.SHIFT);
  await delay(120);
}

export async function createSectionDrag(cdp: CdpSession, box: InspectRect): Promise<InspectSection> {
  const before = (await readInspect(cdp)).sections.map((s) => s.id);
  await pressKey(cdp, "S", "KeyS", CDP_MOD.SHIFT);
  await dragMouse(cdp, [
    { x: box.left, y: box.top },
    { x: box.left + box.width * 0.5, y: box.top + box.height * 0.5 },
    { x: box.left + box.width, y: box.top + box.height },
  ]);
  await pressKey(cdp, "v", "KeyV");
  const ins = await waitForInspect(cdp, (i) => i.sections.some((s) => !before.includes(s.id)), "created section");
  const sec = ins.sections.find((s) => !before.includes(s.id));
  if (!sec) throw new Error("Created section missing from __canvasInspect");
  return sec;
}

export async function createConnectorDrag(
  cdp: CdpSession,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<InspectConnector> {
  const before = (await readInspect(cdp)).connectors.map((c) => c.id);
  await pressKey(cdp, "a", "KeyA");
  await dragMouse(cdp, [from, { x: (from.x + to.x) * 0.5, y: (from.y + to.y) * 0.5 }, to]);
  await pressKey(cdp, "v", "KeyV");
  const ins = await waitForInspect(cdp, (i) => i.connectors.some((c) => !before.includes(c.id)), "created connector");
  const conn = ins.connectors.find((c) => !before.includes(c.id));
  if (!conn) throw new Error("Created connector missing from __canvasInspect");
  return conn;
}

export async function renameSectionInline(
  cdp: CdpSession,
  sec: InspectSection,
  title: string,
): Promise<InspectSection> {
  await dblClickCanvas(cdp, sec.pillLeft + sec.pillWidth * 0.5, sec.pillTop + sec.pillHeight * 0.5);
  await waitForSelector(cdp, "[data-section-title-input]");
  await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
  await insertText(cdp, title);
  await pressKey(cdp, "Enter", "Enter");
  const ins = await waitForInspect(
    cdp,
    (i) => i.sections.some((s) => s.id === sec.id && s.title === title && !s.isEditing),
    `section rename -> ${title}`,
  );
  const updated = ins.sections.find((s) => s.id === sec.id);
  if (!updated) throw new Error("Renamed section missing");
  return updated;
}

export async function renameConnectorInline(
  cdp: CdpSession,
  conn: InspectConnector,
  label: string,
): Promise<InspectConnector> {
  const x =
    conn.labelLeft !== undefined && conn.labelWidth !== undefined
      ? conn.labelLeft + conn.labelWidth * 0.5
      : (conn.startX + conn.endX) * 0.5;
  const y =
    conn.labelTop !== undefined && conn.labelHeight !== undefined
      ? conn.labelTop + conn.labelHeight * 0.5
      : (conn.startY + conn.endY) * 0.5;
  await dblClickCanvas(cdp, x, y);
  await waitForSelector(cdp, "[data-connector-label-input]");
  await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
  await insertText(cdp, label);
  await pressKey(cdp, "Enter", "Enter");
  const ins = await waitForInspect(
    cdp,
    (i) => i.connectors.some((c) => c.id === conn.id && c.label === label && !c.isEditing),
    `connector rename -> ${label}`,
  );
  const updated = ins.connectors.find((c) => c.id === conn.id);
  if (!updated) throw new Error("Renamed connector missing");
  return updated;
}

export async function zoomByKey(cdp: CdpSession, dir: "in" | "out" | "reset", times = 1): Promise<number> {
  if (dir === "reset") {
    await pressKey(cdp, "0", "Digit0", CDP_MOD.CTRL);
    await delay(150);
    return (await readInspect(cdp)).camera.zoom;
  }
  const key = dir === "in" ? "=" : "-";
  const code = dir === "in" ? "Equal" : "Minus";
  for (let i = 0; i < times; i++) {
    await pressKey(cdp, key, code, CDP_MOD.CTRL);
    await delay(90);
  }
  await delay(160);
  return (await readInspect(cdp)).camera.zoom;
}

export async function stepZoomToTarget(cdp: CdpSession, targetZoom: number): Promise<number> {
  let cur = await zoomByKey(cdp, "reset");
  if (Math.abs(targetZoom - 1.0) <= 0.05) return cur;
  const dir = targetZoom < 1.0 ? "out" : "in";
  for (let i = 0; i < 20; i++) {
    if (dir === "out" && cur <= targetZoom) break;
    if (dir === "in" && cur >= targetZoom) break;
    cur = await zoomByKey(cdp, dir, 1);
  }
  if (dir === "out") assertOk(cur <= targetZoom, `Failed zoom out to <= ${targetZoom}, got ${cur}`);
  else assertOk(cur >= targetZoom, `Failed zoom in to >= ${targetZoom}, got ${cur}`);
  return cur;
}

export async function captureAndDecode(cdp: CdpSession, outPath: string): Promise<{ path: string; png: DecodedPng }> {
  const path = await captureScreenshot(cdp, outPath);
  return { path, png: decodePngFile(path) };
}

export async function seedNodeMcp(ownerUrl: string, boardId: string, node: Record<string, unknown>): Promise<void> {
  const res = await mcpToolCall(ownerUrl, "canvas_dispatch_command", {
    board_id: boardId,
    command: { cmd: "create_node", node, agent_turn: null },
  });
  assertOk(!res.isError, `MCP create_node failed: ${res.text}`);
}

export interface StyledCardSeedOpts {
  id: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  text: string;
  chrome?: "card" | "loose";
  font?: "sans" | "serif" | "mono" | "sketch" | "rounded";
  sizing?: "auto_height" | "auto_width" | "fixed";
  align?: "left" | "center" | "right";
  fontSize?: number;
  rotationRad?: number;
  zOrder?: string;
}

function makeStyledCardNode(opts: StyledCardSeedOpts): Record<string, unknown> {
  return {
    id: opts.id,
    parent: null,
    bounds: { x: opts.x, y: opts.y, width: opts.width ?? 260, height: opts.height ?? 110 },
    rotation_rad: opts.rotationRad ?? 0,
    z_order: opts.zOrder ?? `z-${opts.id}`,
    kind: {
      type: "card",
      text_key: `text-${opts.id}`,
      fill: { l: 0.22, c: 0.01, h: 250, a: 1 },
      style: {
        chrome: opts.chrome ?? "card",
        sizing: opts.sizing ?? "auto_height",
        align: opts.align ?? "left",
        font: opts.font ?? "serif",
        base_font_size: opts.fontSize ?? 14,
      },
    },
  };
}

export async function seedStyledCardMcp(ownerUrl: string, boardId: string, opts: StyledCardSeedOpts): Promise<void> {
  await seedNodeMcp(ownerUrl, boardId, makeStyledCardNode(opts));
  if (opts.text.length > 0) {
    const ed = await mcpToolCall(ownerUrl, "canvas_edit_card_text", {
      board_id: boardId,
      node_id: opts.id,
      insert_text: opts.text,
    });
    assertOk(!ed.isError, `MCP edit_card_text failed: ${ed.text}`);
  }
}

export async function assertUprightCardEditor(cdp: CdpSession, card: InspectCard): Promise<void> {
  const edBox = requireVal((await queryBoxes(cdp, "[data-card-editor]"))[0], "[data-card-editor]");
  const transform = await cdp.evalJson<string>(
    `getComputedStyle(document.querySelector("[data-card-editor]")).transform`,
  );
  if (transform !== "none" && transform.startsWith("matrix(")) {
    const nums = transform
      .slice(7, -1)
      .split(",")
      .map((s) => Number(s.trim()));
    assertOk(Math.abs(nums[1] ?? 0) < 0.01 && Math.abs(nums[2] ?? 0) < 0.01, `Editor not upright: ${transform}`);
  }
  const cx = card.left + card.width * 0.5;
  const cy = card.top + card.height * 0.5;
  const ex = edBox.left + edBox.width * 0.5;
  const ey = edBox.top + edBox.height * 0.5;
  assertOk(Math.abs(ex - cx) <= 8 && Math.abs(ey - cy) <= 8, `Lens not centered: (${ex},${ey}) vs (${cx},${cy})`);
}

export function makeSectionNode(id: string, x: number, y: number, title: string): Record<string, unknown> {
  return {
    id,
    parent: null,
    bounds: { x, y, width: 420, height: 280 },
    rotation_rad: 0,
    z_order: `00-${id}`,
    kind: { type: "section", title, fill: { l: 0.28, c: 0.03, h: 240, a: 0.25 } },
  };
}

export function findCard(cards: readonly InspectCard[], id: string): InspectCard {
  const hit = cards.find((c) => c.id === id);
  if (!hit) throw new Error(`Card ${id} not found in __canvasInspect`);
  return hit;
}

export async function getMcpTreeSafe(
  ownerUrl: string,
  boardId: string,
): Promise<{ serverSeq: number; nodeCount: number; nodes: Record<string, unknown>[] }> {
  return getMcpSemanticTree(ownerUrl, boardId);
}

export function requireVal<T>(val: T | undefined | null, label: string): T {
  if (val === undefined || val === null) throw new Error(`Missing required value: ${label}`);
  return val;
}
