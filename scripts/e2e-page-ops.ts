import { setTimeout as delay } from "node:timers/promises";
import { waitForCanvasBoot, waitForSelector } from "./e2e-cdp.ts";
import { CDP_MOD, clickAt, dblClickCanvas, dragMouse, insertText, pressKey, queryBoxes } from "./e2e-cdp-input.ts";
import { createShareLinkApi, mcpToolCall } from "./e2e-clients.ts";
import { startGuestProxy } from "./e2e-guest-proxy.ts";
import {
  asArray,
  asNumber,
  asRecord,
  assertOk,
  type CdpSession,
  isNumber,
  isRecord,
  type PageLaunchOpts,
  type RectBox,
  type TestContext,
} from "./e2e-types.ts";

export interface GuestBrowserSession {
  cdp: CdpSession;
  share: { url: string; jti: string; token: string; exp: number };
  setRevoked: (revoked: boolean) => void;
}

export async function openGuestBoardPage(
  ctx: TestContext,
  boardId: string,
  opts: PageLaunchOpts = {},
): Promise<GuestBrowserSession> {
  const role = opts.guestRole ?? "view";
  const share = await createShareLinkApi(ctx.ownerUrl, { board_id: boardId, role });
  const proxy = await startGuestProxy({
    webUrl: ctx.webUrl,
    guestUrl: ctx.guestUrl,
    originSecret: ctx.originSecret,
    boardId,
    role,
    jti: share.jti,
    exp: share.exp,
  });
  const url = opts.url ?? `${proxy.url}/?board=${encodeURIComponent(boardId)}&guest=1`;
  let cdp: CdpSession;
  try {
    cdp = await ctx.openPage({ ...opts, url });
  } catch (err) {
    await proxy.close();
    throw err;
  }
  const origClose = cdp.close;
  cdp.close = async () => {
    try {
      await origClose();
    } finally {
      await proxy.close();
    }
  };
  try {
    await waitForCanvasBoot(cdp);
    return { cdp, share, setRevoked: proxy.setRevoked };
  } catch (err) {
    await cdp.close();
    throw err;
  }
}

export async function openBoardPage(ctx: TestContext, boardId: string, opts: PageLaunchOpts = {}): Promise<CdpSession> {
  if (opts.guestQuery) {
    return (await openGuestBoardPage(ctx, boardId, opts)).cdp;
  }
  const url = opts.url ?? `${ctx.webUrl}/?board=${encodeURIComponent(boardId)}`;
  const cdp = await ctx.openPage({ ...opts, url });
  try {
    await waitForCanvasBoot(cdp);
    return cdp;
  } catch (err) {
    await cdp.close();
    throw err;
  }
}

async function waitForCardOrEditor(cdp: CdpSession, minCards: number, timeoutMs = 6000): Promise<"editor" | "card"> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await cdp.evalJson<"editor" | "card" | null>(
      `document.querySelector("[data-card-editor]") ? "editor" : document.querySelectorAll("[data-card-id]").length >= ${minCards} ? "card" : null`,
    );
    if (state) return state;
    await delay(80);
  }
  throw new Error(`Timed out waiting for card editor or >= ${minCards} cards`);
}

export async function createCardViaToolbar(cdp: CdpSession, text?: string): Promise<RectBox> {
  const before = (await queryBoxes(cdp, "[data-card-id]")).length;
  const clicked = await cdp.evalJson<boolean>(
    `(() => {
      const btn = document.querySelector('[data-tool-button="card"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`,
  );
  assertOk(clicked, "Card tool button not found");
  const target = await cdp.evalJson<{ x: number; y: number }>(
    `(() => {
      const off = (${before} % 5) * 24;
      const x = Math.max(40, Math.min(window.innerWidth - 40, Math.round(window.innerWidth * 0.5) + off));
      const y = Math.max(90, Math.min(window.innerHeight - 140, Math.round(window.innerHeight * 0.5) + off));
      return { x, y };
    })()`,
  );
  await clickAt(cdp, target.x, target.y);
  const outcome = await waitForCardOrEditor(cdp, before + 1);
  if (outcome === "editor") {
    if (text !== undefined) {
      await waitForSelector(cdp, "[data-card-editor] .cm-content");
      await insertText(cdp, text);
    }
    await pressKey(cdp, "Escape", "Escape");
    await delay(150);
  }
  await waitForCardCount(cdp, before + 1);
  await pressKey(cdp, "v", "KeyV");
  await delay(100);
  const boxes = await queryBoxes(cdp, "[data-card-id]");
  const last = boxes[boxes.length - 1];
  if (!last) throw new Error("Newly created card box missing");
  if (text !== undefined && outcome !== "editor") {
    await editCardAtBox(cdp, last, text);
    const updated = await queryBoxes(cdp, "[data-card-id]");
    return updated[updated.length - 1] ?? last;
  }
  return last;
}

export async function waitForCardCount(cdp: CdpSession, minCount: number, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const count = (await queryBoxes(cdp, "[data-card-id]")).length;
    if (count >= minCount) return;
    await delay(80);
  }
  throw new Error(`Timed out waiting for >= ${minCount} cards`);
}

export async function editCardAtBox(cdp: CdpSession, box: RectBox, text: string): Promise<void> {
  await pressKey(cdp, "v", "KeyV");
  await selectBoxCenter(cdp, box);
  await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
  await waitForSelector(cdp, "[data-card-editor] .cm-content");
  await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
  await insertText(cdp, text);
  await pressKey(cdp, "Escape", "Escape");
  await delay(120);
}

export async function selectBoxCenter(cdp: CdpSession, box: RectBox, cdpMods = 0): Promise<void> {
  await clickAt(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5, cdpMods);
  await delay(80);
}

export async function readSelectionInfo(cdp: CdpSession): Promise<{ count: number; box: RectBox | null }> {
  const raw: unknown = await cdp.evalJson(`(() => {
    const el = document.querySelector("[data-selection-box]");
    if (!el) return { count: 0, box: null };
    const r = el.getBoundingClientRect();
    return {
      count: Number(el.getAttribute("data-selected-count") ?? "0"),
      box: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height },
    };
  })()`);
  const rec = asRecord(raw, "selectionInfo");
  const count = isNumber(rec.count) ? rec.count : 0;
  const b = isRecord(rec.box) ? rec.box : null;
  if (!b) return { count, box: null };
  return {
    count,
    box: {
      left: asNumber(b.left, "sel.left"),
      right: asNumber(b.right, "sel.right"),
      top: asNumber(b.top, "sel.top"),
      bottom: asNumber(b.bottom, "sel.bottom"),
      width: asNumber(b.width, "sel.width"),
      height: asNumber(b.height, "sel.height"),
    },
  };
}

export async function openPalette(cdp: CdpSession, query?: string): Promise<void> {
  await pressKey(cdp, "k", "KeyK", CDP_MOD.CTRL);
  await waitForSelector(cdp, '[role="dialog"][aria-label="Command Palette"] input');
  await cdp.evalJson(`document.querySelector('[role="dialog"][aria-label="Command Palette"] input')?.focus()`);
  await delay(50);
  if (query) {
    await insertText(cdp, query);
    await delay(120);
  }
}

export async function drawInkOnCanvas(cdp: CdpSession, points: readonly { x: number; y: number }[]): Promise<void> {
  await pressKey(cdp, "p", "KeyP");
  await dragMouse(cdp, points);
  await pressKey(cdp, "v", "KeyV");
}

export async function readZoomPercent(cdp: CdpSession): Promise<number> {
  const text = await cdp.evalJson<string>(
    `document.querySelector('[aria-label="Reset zoom to 100%"]')?.textContent ?? ""`,
  );
  const m = /(\d+)%/.exec(text);
  return m?.[1] ? Number(m[1]) : 0;
}

export async function getMcpSemanticTree(
  ownerUrl: string,
  boardId: string,
): Promise<{ serverSeq: number; nodeCount: number; rawInkStrokeCount: number; nodes: Record<string, unknown>[] }> {
  const res = await mcpToolCall(ownerUrl, "canvas_get_semantic_tree", { board_id: boardId });
  assertOk(!res.isError && res.structured !== null, `MCP semantic tree failed: ${res.text}`);
  const st = asRecord(res.structured, "semanticTreePayload");
  const tree = asRecord(st.semantic_tree, "semantic_tree");
  const order = asArray(tree.reading_order, "reading_order").map((item) => asRecord(item, "SemanticNode"));
  const rawInk = typeof tree.raw_ink_stroke_count === "number" ? tree.raw_ink_stroke_count : 0;
  return {
    serverSeq: asNumber(st.server_seq, "server_seq"),
    nodeCount: asNumber(st.node_count, "node_count"),
    rawInkStrokeCount: rawInk,
    nodes: order,
  };
}

export function makeCardNode(
  id: string,
  x: number,
  y: number,
  opts: { width?: number; height?: number; parent?: string | null; textKey?: string } = {},
): Record<string, unknown> {
  return {
    id,
    parent: opts.parent ?? null,
    bounds: { x, y, width: opts.width ?? 220, height: opts.height ?? 120 },
    rotation_rad: 0,
    z_order: `z-${id}`,
    kind: {
      type: "card",
      text_key: opts.textKey ?? `card:${id}`,
      fill: { l: 0.22, c: 0.01, h: 250, a: 1 },
    },
  };
}

export function assertNoBrowserErrors(cdp: CdpSession): void {
  if (cdp.errors.length > 0) {
    throw new Error(`Browser runtime/console errors detected:\n${cdp.errors.join("\n")}`);
  }
}
