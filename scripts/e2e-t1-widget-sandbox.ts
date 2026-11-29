import { setTimeout as delay } from "node:timers/promises";
import { reloadAndWaitCanvas, waitForCondition, waitForSelector } from "./e2e-cdp.ts";
import { clickAt, dblClickCanvas, queryBoxes } from "./e2e-cdp-input.ts";
import { mcpToolCall } from "./e2e-clients.ts";
import { assertNoBrowserErrors, getMcpSemanticTree, openBoardPage } from "./e2e-page-ops.ts";
import { makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";

export const TIER1_WIDGET_SANDBOX: TestCase[] = [
  {
    id: "F18-T1-1",
    tier: 1,
    features: ["F18"],
    title: "Unactivated Widget renders declarative fallback card with 0 iframes in DOM",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-rest-${Date.now()}`;
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-rest-1", 100, 100, { title: "AtRestCard" }),
          agent_turn: null,
        },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForSelector(cdp, '[data-widget-id="w-rest-1"]');
        const iframes = await cdp.evalJson<number>(`document.querySelectorAll("iframe").length`);
        assertEqual(iframes, 0, "Expected 0 iframes mounted before widget activation");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F18-T1-2",
    tier: 1,
    features: ["F18"],
    title: "Activating Widget mounts 1 sandboxed iframe with allow-scripts and strict CSP",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-sandbox-${Date.now()}`;
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("w-act-1", 120, 120), agent_turn: null },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForSelector(cdp, '[data-widget-id="w-act-1"]');
        const box = (await queryBoxes(cdp, '[data-widget-id="w-act-1"]'))[0];
        if (!box) throw new Error("Missing widget box");
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await waitForSelector(cdp, "iframe[sandbox]");
        const attrs = await cdp.evalJson<{ count: number; sandbox: string; srcdoc: string }>(`(() => {
          const els = [...document.querySelectorAll("iframe")];
          const el = els[0];
          return { count: els.length, sandbox: el?.getAttribute("sandbox") ?? "", srcdoc: el?.getAttribute("srcdoc") ?? "" };
        })()`);
        assertEqual(attrs.count, 1, "Expected exactly 1 pooled iframe");
        assertOk(
          attrs.sandbox.includes("allow-scripts") && !attrs.sandbox.includes("allow-same-origin"),
          `Unsafe sandbox: ${attrs.sandbox}`,
        );
        assertOk(
          attrs.srcdoc.includes("default-src 'none'"),
          "Expected strict default-src 'none' CSP in widget srcdoc",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F18-T1-3",
    tier: 1,
    features: ["F18"],
    title: "Widget postMessage widgetState syncs to host, server, and persists across reload",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-sync-${Date.now()}`;
      const html =
        "<!doctype html><body><script>window.parent.postMessage({type:'widgetState',state:{syncedVal:777}},'*');</script></body>";
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("w-sync-1", 120, 120, { html }), agent_turn: null },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForSelector(cdp, '[data-widget-id="w-sync-1"]');
        const box = (await queryBoxes(cdp, '[data-widget-id="w-sync-1"]'))[0];
        if (!box) throw new Error("Missing widget box");
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await waitForCondition(
          async () => JSON.stringify(await getMcpSemanticTree(ctx.ownerUrl, boardId)).includes("777"),
          "Widget postMessage state synced to server before reload",
        );
        await reloadAndWaitCanvas(cdp);
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        assertOk(JSON.stringify(tree).includes("777"), "Widget postMessage state did not persist across reload");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F18-T1-4",
    tier: 1,
    features: ["F18"],
    title: "Deactivating Widget captures cached snapshot and unmounts pooled iframe",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-deact-${Date.now()}`;
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("w-deact-1", 160, 160), agent_turn: null },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForSelector(cdp, '[data-widget-id="w-deact-1"]');
        const box = (await queryBoxes(cdp, '[data-widget-id="w-deact-1"]'))[0];
        if (!box) throw new Error("Missing widget box");
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await waitForSelector(cdp, "iframe[sandbox]");
        await clickAt(cdp, 40, 140);
        await delay(200);
        const iframes = await cdp.evalJson<number>(`document.querySelectorAll("iframe").length`);
        assertEqual(iframes, 0, "Expected iframe unmounted after deactivation");
        const hasPreview = await cdp.evalJson<boolean>(
          `Boolean(document.querySelector('[data-widget-id="w-deact-1"] img, [data-widget-id="w-deact-1"] [data-widget-snapshot]'))`,
        );
        assertOk(hasPreview, "Expected cached preview snapshot after deactivation");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F18-T1-5",
    tier: 1,
    features: ["F18"],
    title: "Switching across 3 Widgets reuses single pooled sandbox (<= 1 iframe)",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-pool-${Date.now()}`;
      for (const [i, x] of [80, 400, 720].entries()) {
        await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
          board_id: boardId,
          command: {
            cmd: "create_node",
            node: makeWidgetNode(`w-pool-${i}`, x, 120, { title: `Pool${i}` }),
            agent_turn: null,
          },
        });
      }
      const cdp = await openBoardPage(ctx, boardId);
      try {
        for (let i = 0; i < 3; i++) {
          await waitForSelector(cdp, `[data-widget-id="w-pool-${i}"]`);
          const box = (await queryBoxes(cdp, `[data-widget-id="w-pool-${i}"]`))[0];
          if (!box) throw new Error(`Missing w-pool-${i}`);
          await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
          await delay(100);
          const count = await cdp.evalJson<number>(`document.querySelectorAll("iframe").length`);
          assertOk(count <= 1, `Pool limit violated: ${count} iframes mounted`);
        }
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
