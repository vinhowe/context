import { reloadAndWaitCanvas, waitForCondition, waitForSelector } from "./e2e-cdp.ts";
import { clickAt, dblClickCanvas } from "./e2e-cdp-input.ts";
import { createBoardApi, mcpToolCall } from "./e2e-clients.ts";
import { assertZeroRestingWidgetDom, waitForInspectWidget } from "./e2e-inspect.ts";
import { assertNoBrowserErrors, getMcpSemanticTree, openBoardPage } from "./e2e-page-ops.ts";
import { makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { assertEqual, assertOk, type CdpSession, type TestCase } from "./e2e-types.ts";

const COUNTER_SYNC_HTML =
  "<!doctype html><body>" +
  '<button id="step" type="button" style="position:fixed;inset:0;width:100%;height:100%">Step</button>' +
  "<script>" +
  "var bootId='b'+Math.random().toString(36).slice(2,10);" +
  "var count=0;" +
  "window.widgetBridge.setState({syncedVal:777,count:count,bootId:bootId});" +
  "document.getElementById('step').addEventListener('click',function(){" +
  "count+=1;window.widgetBridge.setState({count:count,bootId:bootId,syncedVal:777});" +
  "});" +
  "</script></body>";

async function assertIframeSurvivesStep(
  cdp: CdpSession,
  ownerUrl: string,
  boardId: string,
  opts: { x: number; y: number; expectedCount: number; expectedBootId: string },
): Promise<void> {
  await clickAt(cdp, opts.x, opts.y);
  await waitForCondition(async () => {
    const raw = JSON.stringify(await getMcpSemanticTree(ownerUrl, boardId));
    return raw.includes(`count=${opts.expectedCount}`) && raw.includes(opts.expectedBootId);
  }, `Widget state count=${opts.expectedCount} with preserved bootId ${opts.expectedBootId}`);
  const ref = await cdp.evalJson<{ sameIframe: boolean; sameWin: boolean; reloads: number }>(`(() => {
    const el = document.querySelector("iframe[sandbox]");
    return {
      sameIframe: el !== null && el === window.__savedWidgetIframe,
      sameWin: el !== null && el.contentWindow !== null && el.contentWindow === window.__savedWidgetWin,
      reloads: Number(window.__e2eIframeReloads ?? 0),
    };
  })()`);
  assertOk(ref.sameIframe && ref.sameWin, `Iframe or contentWindow changed on count=${opts.expectedCount}`);
  assertEqual(ref.reloads, 0, `Expected 0 iframe reloads on count=${opts.expectedCount}`);
}

export const TIER1_WIDGET_SANDBOX: TestCase[] = [
  {
    id: "F18-T1-1",
    tier: 1,
    features: ["F18"],
    title: "Unactivated Widget renders declarative fallback card with 0 iframes in DOM",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-rest-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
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
        const widget = await waitForInspectWidget(cdp, "w-rest-1");
        assertEqual(widget.active, false, "Expected resting widget before activation");
        await assertZeroRestingWidgetDom(cdp);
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
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("w-act-1", 120, 120), agent_turn: null },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        const box = await waitForInspectWidget(cdp, "w-act-1");
        assertEqual(box.active, false, "Expected resting widget before activation");
        await assertZeroRestingWidgetDom(cdp);
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await waitForSelector(cdp, '[data-widget-id="w-act-1"] iframe[sandbox]');
        const active = await waitForInspectWidget(cdp, "w-act-1", {
          match: (w) => w.active,
          label: "w-act-1 active",
        });
        assertEqual(active.active, true, "Expected w-act-1 active after double-click");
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
    title: "Widget postMessage widgetState syncs to host, server, and persists across reload without iframe reload",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-sync-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-sync-1", 120, 120, { html: COUNTER_SYNC_HTML }),
          agent_turn: null,
        },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        const box = await waitForInspectWidget(cdp, "w-sync-1");
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await waitForSelector(cdp, '[data-widget-id="w-sync-1"] iframe[sandbox]');
        let bootId = "";
        await waitForCondition(async () => {
          const raw = JSON.stringify(await getMcpSemanticTree(ctx.ownerUrl, boardId));
          const match = /bootId=(b[a-z0-9]+)/.exec(raw);
          if (raw.includes("777") && raw.includes("count=0") && match?.[1]) {
            bootId = match[1];
            return true;
          }
          return false;
        }, "Widget postMessage state synced to server before interaction");
        await cdp.evalJson(`(() => {
          const el = document.querySelector("iframe[sandbox]");
          window.__savedWidgetIframe = el;
          window.__savedWidgetWin = el?.contentWindow ?? null;
          window.__e2eIframeReloads = 0;
          el?.addEventListener("load", () => { window.__e2eIframeReloads += 1; });
        })()`);
        const stepX = box.left + box.width * 0.3;
        const stepY = box.top + box.height * 0.5;
        await assertIframeSurvivesStep(cdp, ctx.ownerUrl, boardId, {
          x: stepX,
          y: stepY,
          expectedCount: 1,
          expectedBootId: bootId,
        });
        await assertIframeSurvivesStep(cdp, ctx.ownerUrl, boardId, {
          x: stepX,
          y: stepY,
          expectedCount: 2,
          expectedBootId: bootId,
        });
        await reloadAndWaitCanvas(cdp);
        const treeRaw = JSON.stringify(await getMcpSemanticTree(ctx.ownerUrl, boardId));
        assertOk(treeRaw.includes("777") && treeRaw.includes("count=2"), "Widget state did not persist across reload");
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
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("w-deact-1", 160, 160), agent_turn: null },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        const box = await waitForInspectWidget(cdp, "w-deact-1");
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await waitForSelector(cdp, '[data-widget-id="w-deact-1"] iframe[sandbox]');
        await clickAt(cdp, 40, 140);
        const deactivated = await waitForInspectWidget(cdp, "w-deact-1", {
          match: (w) => !w.active && w.hasSnapshot,
          label: "w-deact-1 snapshot",
        });
        await assertZeroRestingWidgetDom(cdp);
        const iframes = await cdp.evalJson<number>(`document.querySelectorAll("iframe").length`);
        assertEqual(iframes, 0, "Expected iframe unmounted after deactivation");
        assertEqual(deactivated.status, "snapshot", "Expected snapshot status after deactivation");
        assertOk(deactivated.hasSnapshot, "Expected cached preview snapshot after deactivation");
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
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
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
          const box = await waitForInspectWidget(cdp, `w-pool-${i}`);
          await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
          await waitForSelector(cdp, `[data-widget-id="w-pool-${i}"] iframe[sandbox]`);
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
