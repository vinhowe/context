import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { captureScreenshot, waitForCondition, waitForSelector } from "./e2e/cdp.ts";
import {
  CDP_MOD,
  checkCardRunsNoOverlap,
  clickAt,
  dispatchTouch,
  dragMouse,
  pressKey,
  queryAriaNodes,
  queryBoxes,
  rectsOverlap,
  twoFingerPan,
} from "./e2e/cdp-input.ts";
import { createBoardApi, createShareLinkApi, httpJson, mcpRpc, mcpToolCall } from "./e2e/clients.ts";
import { queryInspectCards, waitForInspectSection } from "./e2e/inspect.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  getMcpSemanticTree,
  makeCardNode,
  openBoardPage,
  selectBoxCenter,
} from "./e2e/page-ops.ts";
import { makeOcrInkNode, makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { connectAndHello, extractSnapshotNodeIds, makeGuestHeaders } from "./e2e/sync-client.ts";
import { assertEqual, assertOk, asString, type TestCase } from "./e2e/types.ts";
import {
  assertFfiWidgetOcrExports,
  assertModsContract,
  assertWasmWidgetOcrExports,
  runWasmInChrome,
} from "./e2e/wasm-probe.ts";

export const TIER3_PAIRWISE_B: TestCase[] = [
  {
    id: "P11",
    tier: 3,
    features: ["F4", "F20"],
    title: "Owner vs Guest Split x MCP Pure-Rust Auth & Fail-Closed",
    smoke: true,
    run: async (ctx) => {
      const boardId = `p11-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const share = await createShareLinkApi(ctx.ownerUrl, { board_id: boardId, role: "view" });
      assertEqual((await httpJson(`${ctx.guestUrl}/mcp`, { method: "POST" })).status, 404, "Guest /mcp must 404");
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeCardNode("p11-c", 40, 40), agent_turn: "p11-turn" },
      });
      const guest = await connectAndHello({
        baseUrl: ctx.guestUrl,
        boardId,
        clientId: "p11-guest",
        headers: makeGuestHeaders({
          originSecret: ctx.originSecret,
          boardId,
          role: "view",
          jti: share.jti,
          exp: share.exp,
        }),
      });
      try {
        assertOk(extractSnapshotNodeIds(guest.snapshot).includes("p11-c"), "Guest did not receive MCP-created node");
      } finally {
        guest.client.close();
      }
      await mcpToolCall(ctx.ownerUrl, "canvas_undo_agent_turn", { board_id: boardId, agent_turn: "p11-turn" });
      assertEqual((await getMcpSemanticTree(ctx.ownerUrl, boardId)).nodeCount, 0, "MCP undo failed");
    },
  },
  {
    id: "P12",
    tier: 3,
    features: ["F7", "F14"],
    title: "mods:u8 clean state x iOS Touch Emulation",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `p12-${Date.now()}`, { width: 390, height: 844, dpr: 3, mobile: true });
      try {
        await createCardViaToolbar(cdp, "TouchMods");
        await pressKey(cdp, "Shift", "ShiftLeft", CDP_MOD.SHIFT);
        await twoFingerPan(cdp, 30, 30);
        await dispatchTouch(cdp, "touchStart", [{ id: 1, x: 100, y: 200 }]);
        await dispatchTouch(cdp, "touchEnd", []);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P13",
    tier: 3,
    features: ["F8", "F10"],
    title: "Deep-Select Leaf x Hierarchy Keyboard Esc/Tab",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `p13-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "DeepK1");
        await dragMouse(cdp, [
          { x: c1.left + 20, y: c1.top + 20 },
          { x: c1.left - 160, y: c1.top + 20 },
        ]);
        await createCardViaToolbar(cdp, "DeepK2");
        const boxes = await queryInspectCards(cdp);
        if (!boxes[0] || !boxes[1]) throw new Error("Missing pair");
        await selectBoxCenter(cdp, boxes[0]);
        await selectBoxCenter(cdp, boxes[1], CDP_MOD.SHIFT);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await delay(80);
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, boxes[0], CDP_MOD.CTRL);
        await pressKey(cdp, "Tab", "Tab");
        await pressKey(cdp, "Escape", "Escape");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P14",
    tier: 3,
    features: ["F10", "F16"],
    title: "Desktop 1024x720 Markdown+LaTeX+Section+Connector+ARIA+Screenshot",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `p14-${Date.now()}`, { width: 1024, height: 720 });
      try {
        const md = "# Heading One\n\nEnergy $E = mc^2$";
        const c1 = await createCardViaToolbar(cdp, md);
        await pressKey(cdp, "S", "KeyS", CDP_MOD.SHIFT);
        await dragMouse(cdp, [
          { x: 460, y: 120 },
          { x: 860, y: 460 },
        ]);
        await waitForInspectSection(cdp);
        const aria = await queryAriaNodes(cdp);
        assertOk(
          aria.some((a) => a.headingLevel === "1" && a.label.includes("Heading One")),
          "Heading ARIA projection missing",
        );
        const domCheck = await checkCardRunsNoOverlap(cdp);
        assertEqual(domCheck.hasScaleTransform, false, "CardLayer must not use CSS scale()");
        assertEqual(domCheck.overlaps.length, 0, `Card glyph overlaps: ${domCheck.overlaps.join(",")}`);
        assertOk(c1.width > 0, "Card rendered");
        const shot = await captureScreenshot(cdp, join(ctx.screenshotsDir, "desktop-baseline-1024x720.png"));
        ctx.savedScreenshots.push(shot);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P15",
    tier: 3,
    features: ["F14", "F16"],
    title: "iOS 390x844 Mobile Viewport x ARIA Semantic Tree",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `p15-${Date.now()}`, { width: 390, height: 844, dpr: 3, mobile: true });
      try {
        const card = await createCardViaToolbar(cdp, "# Mobile ARIA");
        await selectBoxCenter(cdp, card);
        await waitForSelector(cdp, "[data-selection-bar]");
        const bar = (await queryBoxes(cdp, "[data-selection-bar]"))[0];
        const dock = (await queryBoxes(cdp, "[data-tool-dock]"))[0];
        assertOk(bar !== undefined && dock !== undefined && !rectsOverlap(bar, dock, 0), "Mobile bar/dock overlap");
        const aria = await queryAriaNodes(cdp);
        assertOk(
          aria.some((a) => a.label.includes("Mobile ARIA")),
          "Mobile ARIA missing card label",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P16",
    tier: 3,
    features: ["F15", "F17"],
    title: "Widget/Ink Schema Invariants x WASM Boundary Safety",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-schema", "widget");
      assertWasmWidgetOcrExports(ctx.repoRoot);
      const sem = await runWasmInChrome<string>(
        ctx,
        `canvas.dispatchJson(JSON.stringify({ cmd: "create_node", node: ${JSON.stringify(makeWidgetNode("p16-w", 40, 40, { title: "P16Widget" }))}, agent_turn: null }));
         canvas.dispatchJson(JSON.stringify({ cmd: "create_node", node: ${JSON.stringify(makeOcrInkNode("p16-ink", 40, 260, "P16OCR"))}, agent_turn: null }));
         let errCaught = false;
         try { canvas.dispatchJson("{malformed"); } catch { errCaught = true; }
         if (!errCaught) throw new Error("Expected malformed dispatch error");
         return canvas.semanticTreeJson();`,
      );
      assertOk(sem.includes("P16Widget") && sem.includes("P16OCR"), "P16 semanticTreeJson missing widget/OCR");
    },
  },
  {
    id: "P17",
    tier: 3,
    features: ["F16", "F18"],
    title: "Widget Sandbox State x Live ARIA Semantic Projection",
    smoke: false,
    run: async (ctx) => {
      const boardId = `p17-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("p17-w", 100, 100, { title: "AriaLiveWidget" }),
          agent_turn: null,
        },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForCondition(
          async () => (await queryAriaNodes(cdp)).some((a) => a.label.includes("AriaLiveWidget")),
          "Widget projected into ARIA",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P18",
    tier: 3,
    features: ["F17", "F19"],
    title: "WASM/FFI Additive Exports x iPad Contract Parity",
    smoke: false,
    run: async (ctx) => {
      assertModsContract(ctx.repoRoot);
      assertWasmWidgetOcrExports(ctx.repoRoot);
      assertFfiWidgetOcrExports(ctx.repoRoot);
      await ctx.runCargoTest("canvas-ffi", "widget");
    },
  },
  {
    id: "P19",
    tier: 3,
    features: ["F19", "F20"],
    title: "Simulated iPad Peer Sync x Pure-Rust MCP OCR/SemanticTree",
    smoke: false,
    run: async (ctx) => {
      const boardId = `p19-${Date.now()}`;
      const ipad = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "ipad-p19", displayName: "iPad" });
      try {
        ipad.client.sendJson({
          type: "push_patch",
          op_id: { client: "ipad-p19", seq: 1 },
          patch: {
            ops: [{ op: "upsert", data: makeWidgetNode("p19-w", 60, 60, { title: "iPadMcpWidget" }) }],
            inverse: [],
            agent_turn: null,
          },
        });
        await waitForCondition(async () => {
          const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
          return tree.nodes.some((n) => asString(n.label, "lbl").includes("iPadMcpWidget"));
        }, "iPad widget reflected in MCP SemanticTree");
        const tools = await mcpRpc(ctx.ownerUrl, "tools/list");
        assertEqual(tools.status, 200, "MCP tools/list status");
      } finally {
        ipad.client.close();
      }
    },
  },
];
