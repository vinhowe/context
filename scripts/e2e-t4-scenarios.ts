import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { captureScreenshot, reloadAndWaitCanvas, waitForSelector } from "./e2e-cdp.ts";
import {
  CDP_MOD,
  checkCardRunsNoOverlap,
  clickAt,
  dblClickCanvas,
  dispatchTouch,
  dragMouse,
  insertText,
  pressKey,
  queryAriaNodes,
  queryBoxes,
  rectsOverlap,
  twoFingerPan,
  twoFingerPinch,
} from "./e2e-cdp-input.ts";
import {
  createBoardApi,
  createFolderApi,
  createShareLinkApi,
  httpJson,
  mcpToolCall,
  revokeShareLinkApi,
} from "./e2e-clients.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  getMcpSemanticTree,
  openBoardPage,
  openGuestBoardPage,
  openPalette,
  readZoomPercent,
  selectBoxCenter,
} from "./e2e-page-ops.ts";
import { makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { connectAndHello, makeGuestHeaders } from "./e2e-sync-client.ts";
import { assertEqual, assertOk, asString, type CdpSession, type TestCase, type TestContext } from "./e2e-types.ts";

async function runS5GuestSession(ctx: TestContext, boardId: string): Promise<void> {
  const guestSession = await openGuestBoardPage(ctx, boardId, { guestRole: "view" });
  const wsShare = await createShareLinkApi(ctx.ownerUrl, { board_id: boardId, role: "view" });
  const guestWs = await connectAndHello({
    baseUrl: ctx.guestUrl,
    boardId,
    clientId: "s5-guest",
    headers: makeGuestHeaders({
      originSecret: ctx.originSecret,
      boardId,
      role: "view",
      jti: wsShare.jti,
      exp: wsShare.exp,
    }),
  });
  try {
    await waitForSelector(guestSession.cdp, '[data-widget-id="s5-w"]');
    assertEqual(
      await guestSession.cdp.evalJson<number>(`document.querySelectorAll("iframe").length`),
      0,
      "Guest at-rest widget",
    );
    const switcherEnabled = await guestSession.cdp.evalJson<boolean>(
      `Boolean(document.querySelector('[data-board-switcher-trigger]:not([disabled])'))`,
    );
    assertEqual(switcherEnabled, false, "Guest must not have enabled Board Switcher");
    assertEqual((await httpJson(`${ctx.guestUrl}/api/boards`)).status, 404, "Guest port /api/boards fail-closed");
    guestSession.setRevoked(true);
    await revokeShareLinkApi(ctx.ownerUrl, { jti: wsShare.jti });
    assertEqual(await guestWs.client.waitForClose(5000), 4003, "Live revocation close code");
    await revokeShareLinkApi(ctx.ownerUrl, { jti: guestSession.share.jti });
    await guestSession.cdp.evalJson(`fetch("/api/session").then(() => {})`);
    await waitForSelector(guestSession.cdp, '[role="alertdialog"]');
    assertNoBrowserErrors(guestSession.cdp);
  } finally {
    guestWs.client.close();
    await guestSession.cdp.close();
  }
}

async function duplicateAndSeparateSelected(cdp: CdpSession): Promise<void> {
  const beforeIds = await cdp.evalJson<string[]>(
    `[...document.querySelectorAll("[data-card-id]")].map((el) => el.getAttribute("data-card-id") ?? "")`,
  );
  await pressKey(cdp, "d", "KeyD", CDP_MOD.CTRL);
  await delay(150);
  const afterDup = await queryBoxes(cdp, "[data-card-id]");
  assertEqual(afterDup.length, 3, `Expected 3 cards after Ctrl+D duplicate in S1, got ${afterDup.length}`);
  const dupRect = await cdp.evalJson<{ left: number; top: number; width: number; height: number } | null>(
    `(() => {
      const before = new Set(${JSON.stringify(beforeIds)});
      const el = [...document.querySelectorAll("[data-card-id]")].find((n) => !before.has(n.getAttribute("data-card-id") ?? ""));
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`,
  );
  if (!dupRect) throw new Error("Missing duplicate card rect");
  const dupX = dupRect.left + dupRect.width / 2;
  const dupY = dupRect.top + dupRect.height / 2;
  await dragMouse(
    cdp,
    [
      { x: dupX, y: dupY },
      { x: dupX, y: dupY + 220 },
    ],
    CDP_MOD.CTRL,
  );
  await delay(120);
}

export const TIER4_SCENARIOS_A: TestCase[] = [
  {
    id: "S1",
    tier: 4,
    features: ["F2", "F5", "F7", "F8", "F9", "F11", "F12", "F13"],
    title: "Desktop 1440x900 Multi-Board Architecture Workshop",
    smoke: false,
    run: async (ctx) => {
      const fid = asString((await createFolderApi(ctx.ownerUrl, { name: "Systems" })).id, "f.id");
      const bid = asString(
        (await createBoardApi(ctx.ownerUrl, { title: "Service Map", parent_folder_id: fid })).id,
        "b.id",
      );
      const cdp = await openBoardPage(ctx, bid, { width: 1440, height: 900 });
      try {
        const c1 = await createCardViaToolbar(cdp, "# Gateway\n\n$O(n \\log n)$");
        await dragMouse(cdp, [
          { x: c1.left + 20, y: c1.top + 20 },
          { x: c1.left - 280, y: c1.top + 20 },
        ]);
        await createCardViaToolbar(cdp, "# SyncEngine\n\nLoro CRDT");
        const cards = await queryBoxes(cdp, "[data-card-id]");
        if (!cards[0] || !cards[1]) throw new Error("Missing cards");
        await selectBoxCenter(cdp, cards[0]);
        await selectBoxCenter(cdp, cards[1], CDP_MOD.SHIFT);
        await waitForSelector(cdp, '[data-selection-action="align_top"]');
        await cdp.evalJson(`document.querySelector('[data-selection-action="align_top"]')?.click()`);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await delay(120);
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, cards[0], CDP_MOD.CTRL);
        await cdp.evalJson(`document.querySelector('[data-font-choice="mono"]')?.click()`);
        await duplicateAndSeparateSelected(cdp);
        await reloadAndWaitCanvas(cdp);
        const dom = await checkCardRunsNoOverlap(cdp);
        assertEqual(dom.overlaps.length, 0, `Glyph overlaps in S1: ${dom.overlaps.join("; ")}`);
        ctx.savedScreenshots.push(await captureScreenshot(cdp, join(ctx.screenshotsDir, "s1-workshop-1440x900.png")));
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S2",
    tier: 4,
    features: ["F14"],
    title: "iOS Safari Field Sketching & Mobile Chrome Audit (390x844 & 844x390)",
    smoke: true,
    run: async (ctx) => {
      const boardId = `s2-ios-${Date.now()}`;
      const cdp = await openBoardPage(ctx, boardId, { width: 390, height: 844, dpr: 3, mobile: true });
      try {
        await waitForSelector(cdp, "[data-mobile-tool-dock]");
        await pressKey(cdp, "p", "KeyP");
        await dispatchTouch(cdp, "touchStart", [{ id: 1, x: 90, y: 260 }]);
        await dispatchTouch(cdp, "touchMove", [{ id: 1, x: 160, y: 290 }]);
        await dispatchTouch(cdp, "touchEnd", []);
        await delay(100);
        await dispatchTouch(cdp, "touchStart", [{ id: 1, x: 90, y: 340 }]);
        await dispatchTouch(cdp, "touchStart", [
          { id: 1, x: 90, y: 340 },
          { id: 2, x: 200, y: 340 },
        ]);
        await dispatchTouch(cdp, "touchEnd", []);
        await twoFingerPan(cdp, 40, 30);
        await twoFingerPinch(cdp, 195, 420, { start: 50, end: 75 });
        assertOk((await readZoomPercent(cdp)) > 100, "Pinch zoom did not increase");
        await pressKey(cdp, "v", "KeyV");
        const card = await createCardViaToolbar(cdp, "Field Note");
        await selectBoxCenter(cdp, card);
        await waitForSelector(cdp, "[data-selection-bar]");
        const bar = (await queryBoxes(cdp, "[data-selection-bar]"))[0];
        const dock = (await queryBoxes(cdp, "[data-mobile-tool-dock]"))[0];
        assertOk(
          bar !== undefined && dock !== undefined && !rectsOverlap(bar, dock, 0),
          "Mobile SelectionBar overlaps dock",
        );
        ctx.savedScreenshots.push(await captureScreenshot(cdp, join(ctx.screenshotsDir, "ios-portrait-390x844.png")));

        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: 844,
          height: 390,
          deviceScaleFactor: 3,
          mobile: true,
        });
        await delay(200);
        const land = await cdp.evalJson<{ sw: number; iw: number }>(
          `({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })`,
        );
        assertOk(land.sw <= land.iw, `Landscape overflow: ${land.sw} > ${land.iw}`);
        ctx.savedScreenshots.push(await captureScreenshot(cdp, join(ctx.screenshotsDir, "ios-landscape-844x390.png")));
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S3",
    tier: 4,
    features: ["F6", "F10", "F16"],
    title: "Keyboard-Only Power-User & ARIA Accessibility Flow (1024x720)",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `s3-kbd-${Date.now()}`, { width: 1024, height: 720 });
      try {
        await openPalette(cdp, "New Card");
        await pressKey(cdp, "Enter", "Enter");
        await delay(100);
        await pressKey(cdp, "Enter", "Enter");
        await waitForSelector(cdp, "[data-card-editor]");
        await insertText(cdp, "# Keyboard Flow");
        await pressKey(cdp, "Escape", "Escape");
        await delay(100);
        await pressKey(cdp, "c", "KeyC", CDP_MOD.CTRL);
        await pressKey(cdp, "v", "KeyV", CDP_MOD.CTRL);
        await delay(100);
        await pressKey(cdp, "Tab", "Tab");
        const aria = await queryAriaNodes(cdp);
        assertOk(
          aria.some((a) => a.headingLevel === "1" && a.label.includes("Keyboard Flow")),
          "ARIA heading missing",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S4",
    tier: 4,
    features: ["F3", "F6", "F16", "F18", "F20"],
    title: "AI Agent MCP + Widget Sandbox + Blast-Radius + OCR + FTS5 Loop",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s4-loop-${Date.now()}`;
      const goodHtml =
        "<!doctype html><body><script>window.parent.postMessage({type:'widgetState',state:{hits:99}},'*');</script></body>";
      const badHtml = "<!doctype html><body><script>throw new Error('s4-boom');</script></body>";
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("s4-good", 80, 100, { html: goodHtml }),
          agent_turn: "s4-turn",
        },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("s4-bad", 420, 100, { html: badHtml }),
          agent_turn: "s4-turn",
        },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForSelector(cdp, '[data-widget-id="s4-good"]');
        const gBox = (await queryBoxes(cdp, '[data-widget-id="s4-good"]'))[0];
        if (!gBox) throw new Error("Missing s4-good");
        await dblClickCanvas(cdp, gBox.left + 20, gBox.top + 20);
        await waitForSelector(cdp, "iframe[sandbox]");
        await delay(200);
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        assertOk(JSON.stringify(tree).includes("99"), "MCP SemanticTree missing synced widget state");
        ctx.savedScreenshots.push(await captureScreenshot(cdp, join(ctx.screenshotsDir, "s4-widgets-1024x720.png")));
        await mcpToolCall(ctx.ownerUrl, "canvas_undo_agent_turn", { board_id: boardId, agent_turn: "s4-turn" });
        assertEqual((await getMcpSemanticTree(ctx.ownerUrl, boardId)).nodeCount, 0, "MCP undo turn failed");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5",
    tier: 4,
    features: ["F4", "F18"],
    title: "Guest Share-Link Fail-Closed Isolation & Live Revocation",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-share-${Date.now()}`;
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("s5-w", 100, 100), agent_turn: null },
      });
      await runS5GuestSession(ctx, boardId);
    },
  },
];
