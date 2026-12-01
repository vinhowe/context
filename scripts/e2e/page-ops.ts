import { setTimeout as delay } from "node:timers/promises";
import { waitForCanvasBoot, waitForCondition, waitForSelector } from "./cdp.ts";
import { CDP_MOD, clickAt, dblClickCanvas, insertText, pressKey } from "./cdp-input.ts";
import { createShareLinkApi, mcpToolCall } from "./clients.ts";
import { startGuestProxy } from "./guest-proxy.ts";
import {
  inspectViewport,
  queryInspectCards,
  selectionCount,
  waitForFontsLoaded,
  waitForInspectCards,
} from "./inspect.ts";
import {
  asArray,
  asNumber,
  asRecord,
  assertOk,
  type CdpSession,
  type PageLaunchOpts,
  type RectBox,
  type TestContext,
} from "./types.ts";

export interface GuestBrowserSession {
  cdp: CdpSession;
  proxyUrl: string;
  share: { url: string; jti: string; token: string; exp: number };
  setRevoked: (revoked: boolean) => void;
}

async function assertNoWebGpuAlert(cdp: CdpSession): Promise<void> {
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
    if (opts.waitForFonts) await waitForFontsLoaded(cdp, 1);
    return { cdp, proxyUrl: proxy.url, share, setRevoked: proxy.setRevoked };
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
    if (opts.waitForFonts) {
      await waitForFontsLoaded(cdp, 1);
      await assertNoWebGpuAlert(cdp);
    }
    return cdp;
  } catch (err) {
    await cdp.close();
    throw err;
  }
}

export async function navigateBoardPage(cdp: CdpSession, url: string): Promise<void> {
  await cdp.evalJson(`(() => { window.__e2eNavGuard = true; return true; })()`);
  await cdp.send("Page.navigate", { url });
  await waitForCondition(() => cdp.evalJson<boolean>(`window.__e2eNavGuard !== true`), "page navigation", 8000, 50);
  await waitForCanvasBoot(cdp);
  await waitForFontsLoaded(cdp, 1);
  await assertNoWebGpuAlert(cdp);
}

async function waitForCardOrEditor(cdp: CdpSession, minCards: number, timeoutMs = 6000): Promise<"editor" | "card"> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hasEditor = await cdp.evalJson<boolean>(`Boolean(document.querySelector("[data-card-editor]"))`);
    if (hasEditor) return "editor";
    const hasCards = await cdp.evalJson<boolean>(
      `(() => { try { return (window.__canvasInspect?.()?.cards.length ?? -1) >= ${minCards}; } catch { return false; } })()`,
    );
    if (hasCards) return "card";
    await delay(80);
  }
  throw new Error(`Timed out waiting for card editor or >= ${minCards} cards`);
}

export async function createCardViaToolbar(cdp: CdpSession, text?: string): Promise<RectBox> {
  const before = (await queryInspectCards(cdp)).length;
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
  const boxes = await queryInspectCards(cdp);
  const last = boxes[boxes.length - 1];
  if (!last) throw new Error("Newly created card box missing");
  if (text !== undefined && outcome !== "editor") {
    await editCardAtBox(cdp, last, text);
    const updated = await queryInspectCards(cdp);
    return updated[updated.length - 1] ?? last;
  }
  return last;
}

async function waitForCardCount(cdp: CdpSession, minCount: number, timeoutMs = 6000): Promise<void> {
  await waitForInspectCards(cdp, minCount, timeoutMs);
}

async function editCardAtBox(cdp: CdpSession, box: RectBox, text: string): Promise<void> {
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
  const sel = (await inspectViewport(cdp)).selection;
  const count = selectionCount(sel);
  if (!sel.box) return { count, box: null };
  return {
    count,
    box: {
      left: sel.box.left,
      right: sel.box.left + sel.box.width,
      top: sel.box.top,
      bottom: sel.box.top + sel.box.height,
      width: sel.box.width,
      height: sel.box.height,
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
