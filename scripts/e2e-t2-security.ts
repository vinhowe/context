import {
  createBoardApi,
  createShareLinkApi,
  httpJson,
  invokeShareWorker,
  makeWorkerEnv,
  mintSignedShareToken,
  SHARE_COOKIE_NAME,
} from "./e2e/clients.ts";
import { makeCardNode } from "./e2e/page-ops.ts";
import { connectAndHello, makeGuestHeaders, openRawBoardWs, WsUpgradeError } from "./e2e/sync-client.ts";
import { assertEqual, asString, type TestCase } from "./e2e/types.ts";

export const TIER2_SECURITY: TestCase[] = [
  {
    id: "F4-T2-1",
    tier: 2,
    features: ["F4"],
    title: "Guest port rejects /api/boards, /api/folders, /api/search, /api/share, /api/prefs, /mcp, /health with 404",
    smoke: true,
    run: async (ctx) => {
      for (const path of [
        "/api/boards",
        "/api/folders",
        "/api/search?q=home",
        "/api/share?board_id=home",
        "/api/prefs",
        "/mcp",
        "/health",
      ]) {
        const res = await httpJson(`${ctx.guestUrl}${path}`, {
          method: path === "/mcp" ? "POST" : "GET",
        });
        assertEqual(res.status, 404, `Expected 404 on guest port for ${path}`);
      }
    },
  },
  {
    id: "F4-T2-2",
    tier: 2,
    features: ["F4"],
    title: "CF Worker handleWorkerRequest blocks owner endpoints (404) and mutating HTTP verbs (405)",
    smoke: true,
    run: async (ctx) => {
      const now = Math.floor(Date.now() / 1000);
      const token = await mintSignedShareToken(ctx.shareSeedB64, {
        v: 1,
        b: "home",
        r: "edit",
        iat: now - 5,
        exp: now + 3600,
        jti: "jti_blk_1",
        kid: "k1",
      });
      const env = makeWorkerEnv(ctx.sharePubKeyB64, ctx.originSecret);
      for (const path of [
        "/mcp",
        "/mcp/call",
        "/health",
        "/api/boards",
        "/api/folders",
        "/api/search?q=a",
        "/api/prefs",
        "/api/share/revoke",
      ]) {
        const res = await invokeShareWorker(
          new Request(`https://share.example${path}`, { headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` } }),
          env,
          { nowSecs: now },
        );
        assertEqual(res.status, 404, `CF Worker must return 404 for ${path}`);
      }
      for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
        const res = await invokeShareWorker(new Request("https://share.example/api/session", { method }), env, {
          nowSecs: now,
        });
        assertEqual(res.status, 405, `CF Worker must return 405 for ${method}`);
      }
    },
  },
  {
    id: "F4-T2-3",
    tier: 2,
    features: ["F4"],
    title: "View-only guest WS PushPatch returns Rejected(read_only) without mutating board",
    smoke: true,
    run: async (ctx) => {
      const boardId = `f4-ro-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: "F4 ReadOnly Board" });
      const share = await createShareLinkApi(ctx.ownerUrl, { board_id: boardId, role: "view" });
      const { client } = await connectAndHello({
        baseUrl: ctx.guestUrl,
        boardId,
        clientId: "ro-guest",
        headers: makeGuestHeaders({
          originSecret: ctx.originSecret,
          boardId,
          role: "view",
          jti: share.jti,
          exp: share.exp,
        }),
      });
      try {
        client.sendJson({
          type: "push_patch",
          op_id: { client: "ro-guest", seq: 1 },
          patch: { ops: [{ op: "upsert", data: makeCardNode("evil-card", 0, 0) }], inverse: [], agent_turn: null },
        });
        const rej = await client.waitForMsg((m) => m.type === "rejected");
        assertEqual(asString(rej.raw.reason, "rejected.reason"), "read_only", "Expected read_only rejection");
      } finally {
        client.close();
      }
    },
  },
  {
    id: "F4-T2-4",
    tier: 2,
    features: ["F4"],
    title: "Guest headers scoped to board A attempting /ws/board/B fail with 403",
    smoke: true,
    run: async (ctx) => {
      const now = Math.floor(Date.now() / 1000);
      let caughtStatus = 0;
      try {
        const ws = await openRawBoardWs(
          ctx.guestUrl,
          "board-b",
          makeGuestHeaders({
            originSecret: ctx.originSecret,
            boardId: "board-a",
            role: "edit",
            jti: "jti-x",
            exp: now + 600,
          }),
        );
        ws.close();
      } catch (err) {
        if (err instanceof WsUpgradeError) caughtStatus = err.statusCode;
      }
      assertEqual(caughtStatus, 403, "Cross-board guest WS must fail with 403");
    },
  },
  {
    id: "F4-T2-5",
    tier: 2,
    features: ["F4"],
    title: "Tampered Ed25519 signature, expired exp, and wrong origin secret fail closed with 401",
    smoke: true,
    run: async (ctx) => {
      const now = Math.floor(Date.now() / 1000);
      const token = await mintSignedShareToken(ctx.shareSeedB64, {
        v: 1,
        b: "home",
        r: "view",
        iat: now - 10,
        exp: now + 300,
        jti: "jti_tamp_1",
        kid: "k1",
      });
      const env = makeWorkerEnv(ctx.sharePubKeyB64, ctx.originSecret);
      const tampered = await invokeShareWorker(new Request(`https://share.example/s/${token}X`), env, { nowSecs: now });
      assertEqual(tampered.status, 401, "Tampered token must fail with 401");

      const expired = await invokeShareWorker(new Request(`https://share.example/s/${token}`), env, {
        nowSecs: now + 301,
      });
      assertEqual(expired.status, 401, "Expired token must fail with 401");

      let badSecretStatus = 0;
      try {
        const ws = await openRawBoardWs(
          ctx.guestUrl,
          "home",
          makeGuestHeaders({
            originSecret: "wrong-secret-012345678901234567890123",
            boardId: "home",
            role: "view",
            jti: "jti_bad",
            exp: now + 600,
          }),
        );
        ws.close();
      } catch (err) {
        if (err instanceof WsUpgradeError) badSecretStatus = err.statusCode;
      }
      assertEqual(badSecretStatus, 401, "Bad origin secret must fail with 401");
    },
  },
];
