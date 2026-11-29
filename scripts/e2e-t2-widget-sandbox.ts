import { setTimeout as delay } from "node:timers/promises";
import { waitForCondition, waitForSelector } from "./e2e-cdp.ts";
import { dblClickCanvas, dragMouse, pressKey, queryBoxes } from "./e2e-cdp-input.ts";
import { createBoardApi, mcpToolCall } from "./e2e-clients.ts";
import { assertNoBrowserErrors, getMcpSemanticTree, openBoardPage } from "./e2e-page-ops.ts";
import { makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";

export const TIER2_WIDGET_SANDBOX: TestCase[] = [
  {
    id: "F18-T2-1",
    tier: 2,
    features: ["F18"],
    title: "Crashing widget JS renders selectable, movable, deletable fallback error card",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-crash-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const crashHtml = "<!doctype html><body><script>throw new Error('widget-boom');</script></body>";
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-crash", 100, 100, { html: crashHtml }),
          agent_turn: null,
        },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForSelector(cdp, '[data-widget-id="w-crash"]');
        const box = (await queryBoxes(cdp, '[data-widget-id="w-crash"]'))[0];
        if (!box) throw new Error("Missing w-crash");
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await waitForSelector(cdp, '[data-widget-id="w-crash"][data-widget-error], [data-widget-fallback="w-crash"]');
        await dragMouse(cdp, [
          { x: box.left + 20, y: box.top + 20 },
          { x: box.left + 120, y: box.top + 80 },
        ]);
        await pressKey(cdp, "Delete", "Delete");
        await delay(150);
        assertEqual((await queryBoxes(cdp, '[data-widget-id="w-crash"]')).length, 0, "Fallback card not deletable");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F18-T2-2",
    tier: 2,
    features: ["F18"],
    title: "Unresponsive infinite-loop widget times out to fallback without wedging healthy widget B",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-timeout-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const hangHtml = "<!doctype html><body><script>while(true){}</script></body>";
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("w-hang", 80, 100, { html: hangHtml }), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-ok", 420, 100, { title: "HealthyB" }),
          agent_turn: null,
        },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForSelector(cdp, '[data-widget-id="w-hang"]');
        const hangBox = (await queryBoxes(cdp, '[data-widget-id="w-hang"]'))[0];
        const okBox = (await queryBoxes(cdp, '[data-widget-id="w-ok"]'))[0];
        if (!hangBox || !okBox) throw new Error("Missing widgets");
        await dblClickCanvas(cdp, hangBox.left + hangBox.width * 0.5, hangBox.top + hangBox.height * 0.5);
        await waitForSelector(
          cdp,
          '[data-widget-id="w-hang"][data-widget-error], [data-widget-fallback="w-hang"]',
          12_000,
        );
        await dblClickCanvas(cdp, okBox.left + okBox.width * 0.5, okBox.top + okBox.height * 0.5);
        await waitForSelector(cdp, "iframe[sandbox]");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F18-T2-3",
    tier: 2,
    features: ["F18"],
    title: "Malformed or prototype-polluting postMessage payload is rejected safely",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-badmsg-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const badMsgHtml =
        "<!doctype html><body><script>window.parent.postMessage('{\"__proto__\":{\"polluted\":true}}','*');window.parent.postMessage({type:'widgetState',state:'not-valid'},'*');</script></body>";
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-badmsg", 100, 100, { html: badMsgHtml }),
          agent_turn: null,
        },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForSelector(cdp, '[data-widget-id="w-badmsg"]');
        const box = (await queryBoxes(cdp, '[data-widget-id="w-badmsg"]'))[0];
        if (!box) throw new Error("Missing w-badmsg");
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await delay(250);
        const polluted = await cdp.evalJson<boolean>(`Boolean(({}).polluted)`);
        assertEqual(polluted, false, "Prototype pollution occurred from widget postMessage");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F18-T2-4",
    tier: 2,
    features: ["F18"],
    title: "Widget attempting external fetch is blocked by CSP default-src none",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-csp-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const netHtml =
        "<!doctype html><body><script>fetch('https://example.com').then(()=>window.parent.postMessage({type:'widgetState',state:{exfil:true}},'*')).catch(()=>window.parent.postMessage({type:'widgetState',state:{blocked:true}},'*'));</script></body>";
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("w-csp", 100, 100, { html: netHtml }), agent_turn: null },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForSelector(cdp, '[data-widget-id="w-csp"]');
        const box = (await queryBoxes(cdp, '[data-widget-id="w-csp"]'))[0];
        if (!box) throw new Error("Missing w-csp");
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await delay(300);
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        assertOk(!JSON.stringify(tree).includes("exfil"), "External fetch succeeded despite CSP");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F18-T2-5",
    tier: 2,
    features: ["F18"],
    title: "Read-only guest cannot persist widgetState mutations to board",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-guest-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const mutateHtml =
        "<!doctype html><body><script>window.parent.postMessage({type:'widgetState',state:{locked:999}},'*');</script></body>";
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-ro", 100, 100, { html: mutateHtml, stateJson: JSON.stringify({ locked: 1 }) }),
          agent_turn: null,
        },
      });
      const cdp = await openBoardPage(ctx, boardId, { guestQuery: true, guestRole: "view" });
      try {
        await waitForSelector(cdp, '[data-widget-id="w-ro"]');
        const box = (await queryBoxes(cdp, '[data-widget-id="w-ro"]'))[0];
        if (!box) throw new Error("Missing w-ro");
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await delay(150);
        assertEqual(
          await cdp.evalJson<number>(`document.querySelectorAll("iframe").length`),
          0,
          "Read-only guest must not mount interactive widget iframe",
        );
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        const rawTree = JSON.stringify(tree);
        assertOk(!rawTree.includes("999"), "Read-only guest mutated widgetState on server");
        assertOk(rawTree.includes("locked"), "Original widget state missing on server");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F18-T2-6",
    tier: 2,
    features: ["F18"],
    title: "External MCP state_json update reaches active mounted widget without reloading iframe",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f18-extstate-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const extHtml =
        "<!doctype html><body><script>" +
        "var bootId='ext-'+Math.random().toString(36).slice(2,8);" +
        "window.widgetBridge.onStateUpdate(function(s){" +
        "if(s&&s.externalVal&&!s.ack){" +
        "window.widgetBridge.setState({externalVal:window.__WIDGET_STATE__.externalVal,ack:true,bootId:bootId});" +
        "}});</script></body>";
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-ext", 100, 100, { html: extHtml, stateJson: JSON.stringify({ count: 0 }) }),
          agent_turn: null,
        },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForSelector(cdp, '[data-widget-id="w-ext"]');
        const box = (await queryBoxes(cdp, '[data-widget-id="w-ext"]'))[0];
        if (!box) throw new Error("Missing w-ext");
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await waitForSelector(cdp, "iframe[sandbox]");
        await cdp.evalJson(`(() => {
          const el = document.querySelector("iframe[sandbox]");
          window.__savedExtIframe = el;
          window.__savedExtWin = el?.contentWindow ?? null;
          window.__e2eExtReloads = 0;
          el?.addEventListener("load", () => { window.__e2eExtReloads += 1; });
        })()`);
        await mcpToolCall(ctx.ownerUrl, "canvas_update_widget", {
          board_id: boardId,
          node_id: "w-ext",
          state_json: JSON.stringify({ externalVal: "hello-mcp-42" }),
        });
        await waitForCondition(async () => {
          const raw = JSON.stringify(await getMcpSemanticTree(ctx.ownerUrl, boardId));
          return raw.includes("hello-mcp-42") && raw.includes("ack=true");
        }, "Active widget received external state_json update and echoed ack");
        const ref = await cdp.evalJson<{ sameIframe: boolean; sameWin: boolean; reloads: number }>(`(() => {
          const el = document.querySelector("iframe[sandbox]");
          return {
            sameIframe: el !== null && el === window.__savedExtIframe,
            sameWin: el !== null && el.contentWindow !== null && el.contentWindow === window.__savedExtWin,
            reloads: Number(window.__e2eExtReloads ?? 0),
          };
        })()`);
        assertOk(ref.sameIframe && ref.sameWin, "Iframe or contentWindow reloaded on external state_json update");
        assertEqual(ref.reloads, 0, "Expected 0 iframe reloads on external state_json update");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
