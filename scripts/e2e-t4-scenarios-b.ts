import { setTimeout as delay } from "node:timers/promises";
import { waitForCanvasBoot, waitForCondition } from "./e2e-cdp.ts";
import { CDP_MOD, clickAt, dragMouse, pressKey } from "./e2e-cdp-input.ts";
import {
  createBoardApi,
  createFolderApi,
  httpJson,
  invokeShareWorker,
  makeWorkerEnv,
  mcpToolCall,
  mintSignedShareToken,
  searchResultsApi,
  SHARE_COOKIE_NAME,
} from "./e2e-clients.ts";
import {
  assertZeroRestingWidgetDom,
  queryInspectCards,
  queryInspectWidgets,
  waitForInspectWidget,
} from "./e2e-inspect.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  getMcpSemanticTree,
  makeCardNode,
  openBoardPage,
  openPalette,
  selectBoxCenter,
} from "./e2e-page-ops.ts";
import { makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { connectAndHello, extractSnapshotNodeIds } from "./e2e-sync-client.ts";
import { assertEqual, assertOk, asString, type TestCase, type TestContext } from "./e2e-types.ts";

async function seedStressBoard(ctx: TestContext, idx: number): Promise<string> {
  const bid = asString((await createBoardApi(ctx.ownerUrl, { title: `StressBoard-${idx}` })).id, "b.id");
  await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
    board_id: bid,
    command: {
      cmd: "create_node",
      node: makeWidgetNode(`s6-w-${idx}`, 80, 80, { title: `WidgetBoard${idx}` }),
      agent_turn: null,
    },
  });
  await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
    board_id: bid,
    command: { cmd: "create_node", node: makeCardNode(`s6-c-${idx}`, 400, 80), agent_turn: null },
  });
  await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
    board_id: bid,
    node_id: `s6-c-${idx}`,
    insert_text: `StressBeacon${idx}`,
  });
  return bid;
}

export const TIER4_SCENARIOS_B: TestCase[] = [
  {
    id: "S6",
    tier: 4,
    features: ["F2", "F3", "F5", "F6", "F18"],
    title: "Cross-Board FTS5 Global Search & Rapid Board-Switch Stress",
    smoke: false,
    run: async (ctx) => {
      const boards = await Promise.all([0, 1, 2, 3].map((i) => seedStressBoard(ctx, i)));
      const fts = await searchResultsApi(ctx.ownerUrl, "StressBeacon2");
      assertOk(
        fts.some((r) => r.board_title === "StressBoard-2"),
        "FTS5 missed StressBeacon2 -> StressBoard-2",
      );
      const cdp = await openBoardPage(ctx, boards[0] ?? "home");
      try {
        let prevIdx = 0;
        for (const [query, idx] of [
          ["StressBeacon2", 2],
          ["StressBoard-1", 1],
          ["StressBoard-3", 3],
          ["StressBoard-0", 0],
        ] as const) {
          await openPalette(cdp, query);
          await waitForCondition(async () => {
            const opts = await cdp.evalJson<string>(
              `[...document.querySelectorAll('[data-palette-item]')].map((e) => e.textContent ?? "").join(" | ")`,
            );
            return opts.includes(query) || opts.includes(`StressBoard-${idx}`);
          }, `Palette surfaced ${query}`);
          await pressKey(cdp, "Enter", "Enter");
          await waitForCanvasBoot(cdp);
          await waitForInspectWidget(cdp, `s6-w-${idx}`);
          const leaked = (await queryInspectWidgets(cdp)).some((w) => w.id === `s6-w-${prevIdx}`);
          assertEqual(leaked, false, `Widget s6-w-${prevIdx} bled into StressBoard-${idx}`);
          await assertZeroRestingWidgetDom(cdp);
          assertOk(
            (await cdp.evalJson<number>(`document.querySelectorAll("iframe").length`)) <= 1,
            "Pooled iframe limit exceeded",
          );
          prevIdx = idx;
        }
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S7",
    tier: 4,
    features: ["F4", "F20"],
    title: "Guest Edge Proxy & Ed25519 Token Security Audit",
    smoke: true,
    run: async (ctx) => {
      const now = Math.floor(Date.now() / 1000);
      const token = await mintSignedShareToken(ctx.shareSeedB64, {
        v: 1,
        b: "board-sec",
        r: "edit",
        iat: now - 5,
        exp: now + 3600,
        jti: "jti_audit_1",
        kid: "k1",
        n: "Auditor",
      });
      const env = makeWorkerEnv(ctx.sharePubKeyB64, ctx.originSecret);
      let forwardedHeaders: Headers | null = null;
      const mockFetch: typeof fetch = (_input, init) => {
        forwardedHeaders = new Headers(init?.headers);
        return Promise.resolve(new Response("ok", { status: 200 }));
      };

      const wrong = await invokeShareWorker(
        new Request("https://share.example/ws/board/other-board", {
          headers: { Upgrade: "websocket", Cookie: `${SHARE_COOKIE_NAME}=${token}` },
        }),
        env,
        { nowSecs: now, originFetch: mockFetch },
      );
      assertEqual(wrong.status, 403, "Cross-board WS must return 403");

      const ok = await invokeShareWorker(
        new Request("https://share.example/ws/board/board-sec", {
          headers: {
            Upgrade: "websocket",
            Connection: "Upgrade",
            "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
            "Sec-WebSocket-Version": "13",
            "Tailscale-User-Login": "spoofed@evil.invalid",
            Cookie: `${SHARE_COOKIE_NAME}=${token}`,
          },
        }),
        env,
        { nowSecs: now, originFetch: mockFetch },
      );
      assertEqual(ok.status, 200, "Valid WS proxy should succeed");
      const hdrs = forwardedHeaders as Headers | null;
      assertEqual(hdrs?.get("Tailscale-User-Login") ?? null, null, "Spoofed Tailscale header leaked");
      assertEqual(hdrs?.get("X-Canvas-Origin-Secret") ?? "", ctx.originSecret, "Origin secret missing");
      assertEqual((await httpJson(`${ctx.guestUrl}/mcp`, { method: "POST" })).status, 404, "Guest /mcp fail-closed");
    },
  },
  {
    id: "S8",
    tier: 4,
    features: ["F2", "F3", "F5", "F6", "F13", "F20"],
    title: "Folder Hierarchy + Multi-Board + Connector Label + OCR Search Roundtrip",
    smoke: false,
    run: async (ctx) => {
      const fid = asString((await createFolderApi(ctx.ownerUrl, { name: "S8Folder" })).id, "f.id");
      const bid = asString(
        (await createBoardApi(ctx.ownerUrl, { title: "S8Board", parent_folder_id: fid })).id,
        "b.id",
      );
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: bid,
        command: {
          cmd: "create_node",
          node: {
            id: "s8-ink",
            parent: null,
            bounds: { x: 20, y: 20, width: 100, height: 40 },
            rotation_rad: 0,
            z_order: "z-1",
            kind: {
              type: "ink",
              origin: { x: 20, y: 20 },
              created_at_ms: 1700000000,
              color: { l: 0.7, c: 0.1, h: 250, a: 1 },
              base_width: 3,
              points: [{ dx: 15, dy: 0, dt_ms: 16, pressure: 0.5, tilt_x: 0, tilt_y: 0 }],
            },
          },
          agent_turn: null,
        },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_write_ink_ocr", {
        board_id: bid,
        node_id: "s8-ink",
        ocr_text: "S8RoundtripKeyword",
      });
      const search = await searchResultsApi(ctx.ownerUrl, "S8RoundtripKeyword");
      assertOk(
        search.some((r) => r.board_id === bid),
        "S8 OCR keyword search missed board",
      );
    },
  },
  {
    id: "S9",
    tier: 4,
    features: ["F7", "F8", "F9", "F10", "F11", "F12", "F13"],
    title: "Figma Interaction Parity Marathon (1440x900)",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `s9-${Date.now()}`, { width: 1440, height: 900 });
      try {
        const c1 = await createCardViaToolbar(cdp, "MarathonA");
        await dragMouse(cdp, [
          { x: c1.left + 20, y: c1.top + 20 },
          { x: c1.left - 280, y: c1.top + 20 },
        ]);
        await createCardViaToolbar(cdp, "MarathonB");
        const boxes = await queryInspectCards(cdp);
        if (!boxes[0] || !boxes[1]) throw new Error("Missing cards");
        await selectBoxCenter(cdp, boxes[0]);
        await selectBoxCenter(cdp, boxes[1], CDP_MOD.SHIFT);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await delay(80);
        await pressKey(cdp, "Enter", "Enter");
        await pressKey(cdp, "Tab", "Tab");
        await pressKey(cdp, "Escape", "Escape");
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, boxes[0], CDP_MOD.CTRL);
        await pressKey(cdp, "c", "KeyC", CDP_MOD.CTRL);
        await pressKey(cdp, "v", "KeyV", CDP_MOD.CTRL);
        await delay(100);
        assertEqual((await queryInspectCards(cdp)).length, 3, "Expected pasted leaf copy");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S10",
    tier: 4,
    features: ["F15", "F16", "F17", "F19"],
    title: "Cross-Platform Sync & Schema Contract Convergence (Web + iPad + Rust/FFI)",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-schema", "widget");
      await ctx.runCargoTest("canvas-sync", "dst");
      await ctx.runCargoTest("canvas-ffi", "widget");
      const boardId = `s10-${Date.now()}`;
      const ipad = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "ipad-s10", displayName: "iPad" });
      const web = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "web-s10", displayName: "Web" });
      try {
        ipad.client.sendJson({
          type: "push_patch",
          op_id: { client: "ipad-s10", seq: 1 },
          patch: {
            ops: [{ op: "upsert", data: makeWidgetNode("s10-w", 40, 40, { title: "CrossPlatWidget" }) }],
            inverse: [],
            agent_turn: null,
          },
        });
        web.client.sendJson({
          type: "push_patch",
          op_id: { client: "web-s10", seq: 1 },
          patch: { ops: [{ op: "upsert", data: makeCardNode("s10-c", 360, 40) }], inverse: [], agent_turn: null },
        });
        await delay(250);
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        assertEqual(tree.nodeCount, 2, "Expected converged Web + iPad nodes");
        const verify = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "verify-s10" });
        try {
          const ids = extractSnapshotNodeIds(verify.snapshot);
          assertOk(ids.includes("s10-w") && ids.includes("s10-c"), "Missing converged nodes in snapshot");
        } finally {
          verify.client.close();
        }
      } finally {
        ipad.client.close();
        web.client.close();
      }
    },
  },
];
