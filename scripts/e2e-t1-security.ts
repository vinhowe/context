import {
  createBoardApi,
  createShareLinkApi,
  httpJson,
  invokeShareWorker,
  makeWorkerEnv,
  mintSignedShareToken,
  revokeShareLinkApi,
  SHARE_COOKIE_NAME,
} from "./e2e-clients.ts";
import { makeCardNode } from "./e2e-page-ops.ts";
import { connectAndHello, extractSnapshotNodeIds, makeGuestHeaders } from "./e2e-sync-client.ts";
import {
  asArray,
  asBoolean,
  asRecord,
  assertEqual,
  assertIncludes,
  assertOk,
  asString,
  type TestCase,
} from "./e2e-types.ts";

export const TIER1_SECURITY: TestCase[] = [
  {
    id: "F4-T1-1",
    tier: 1,
    features: ["F4"],
    title: "Owner port exposes boards, folders, search, share, and MCP",
    smoke: false,
    run: async (ctx) => {
      assertEqual((await httpJson(`${ctx.ownerUrl}/api/boards`)).status, 200, "owner /api/boards");
      assertEqual((await httpJson(`${ctx.ownerUrl}/api/folders`)).status, 200, "owner /api/folders");
      assertEqual((await httpJson(`${ctx.ownerUrl}/api/search?q=home`)).status, 200, "owner /api/search");
      assertEqual((await httpJson(`${ctx.ownerUrl}/api/share?board_id=home`)).status, 200, "owner /api/share");
      const mcp = await httpJson(`${ctx.ownerUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      assertEqual(mcp.status, 200, "owner /mcp");
    },
  },
  {
    id: "F4-T1-2",
    tier: 1,
    features: ["F4"],
    title: "View share token connects to guest WS port with valid X-Canvas-* headers",
    smoke: true,
    run: async (ctx) => {
      const boardId = `f4-view-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: "F4 View Board" });
      const share = await createShareLinkApi(ctx.ownerUrl, { board_id: boardId, role: "view", nickname: "Viewer" });
      const { client, snapshot } = await connectAndHello({
        baseUrl: ctx.guestUrl,
        boardId,
        clientId: "guest-view-1",
        headers: makeGuestHeaders({
          originSecret: ctx.originSecret,
          boardId,
          role: "view",
          jti: share.jti,
          exp: share.exp,
          nickname: "Viewer",
        }),
      });
      try {
        assertEqual(asString(snapshot.board_id, "snapshot.board_id"), boardId, "guest snapshot board_id");
        assertOk(Array.isArray(snapshot.nodes), "guest snapshot nodes array");
      } finally {
        client.close();
      }
    },
  },
  {
    id: "F4-T1-3",
    tier: 1,
    features: ["F4"],
    title: "Edit share token commits PushPatch on guest WS and broadcasts to owner",
    smoke: true,
    run: async (ctx) => {
      const boardId = `f4-edit-${Date.now()}`;
      const share = await createShareLinkApi(ctx.ownerUrl, { board_id: boardId, role: "edit", nickname: "Editor" });
      const owner = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "owner-peer" });
      const guest = await connectAndHello({
        baseUrl: ctx.guestUrl,
        boardId,
        clientId: "guest-edit-1",
        headers: makeGuestHeaders({
          originSecret: ctx.originSecret,
          boardId,
          role: "edit",
          jti: share.jti,
          exp: share.exp,
          nickname: "Editor",
        }),
      });
      try {
        const nodeId = `guest-card-${Date.now()}`;
        guest.client.sendJson({
          type: "push_patch",
          op_id: { client: "guest-edit-1", seq: 1 },
          patch: {
            ops: [{ op: "upsert", data: makeCardNode(nodeId, 50, 50) }],
            inverse: [{ op: "remove", data: nodeId }],
            agent_turn: null,
          },
        });
        const committed = await owner.client.waitForMsg((m) => m.type === "committed");
        assertOk(JSON.stringify(committed.raw).includes(nodeId), "Owner did not receive guest committed node");
        const reconnect = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "owner-check" });
        try {
          assertOk(extractSnapshotNodeIds(reconnect.snapshot).includes(nodeId), "Guest edit did not persist");
        } finally {
          reconnect.client.close();
        }
      } finally {
        guest.client.close();
        owner.client.close();
      }
    },
  },
  {
    id: "F4-T1-4",
    tier: 1,
    features: ["F4"],
    title: "CF Worker /s/<token> sets HttpOnly cookie and /api/session returns guest claims",
    smoke: true,
    run: async (ctx) => {
      const now = Math.floor(Date.now() / 1000);
      const token = await mintSignedShareToken(ctx.shareSeedB64, {
        v: 1,
        b: "home",
        r: "view",
        iat: now - 5,
        exp: now + 3600,
        jti: "jti_cf_1",
        kid: "k1",
        n: "Ada",
      });
      const env = makeWorkerEnv(ctx.sharePubKeyB64, ctx.originSecret);
      const entry = await invokeShareWorker(new Request(`https://share.example/s/${token}`), env, { nowSecs: now });
      assertEqual(entry.status, 302, "/s/<token> status");
      assertEqual(entry.headers.get("Location"), "/?board=home&guest=1", "Redirect location");
      const cookie = entry.headers.get("Set-Cookie") ?? "";
      assertIncludes(cookie, `${SHARE_COOKIE_NAME}=${token}`, "Share cookie value");
      assertIncludes(cookie, "HttpOnly", "HttpOnly flag");

      const sess = await invokeShareWorker(
        new Request("https://share.example/api/session", { headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` } }),
        env,
        { nowSecs: now },
      );
      assertEqual(sess.status, 200, "/api/session status");
      const body = asRecord(await sess.json(), "session");
      assertEqual(asBoolean(body.guest, "session.guest"), true, "session.guest");
      assertEqual(asString(body.board_id, "session.board_id"), "home", "session.board_id");
      assertEqual(asString(body.role, "session.role"), "view", "session.role");
    },
  },
  {
    id: "F4-T1-5",
    tier: 1,
    features: ["F4"],
    title: "Revoking share JTI closes active guest WebSocket with code 4003",
    smoke: true,
    run: async (ctx) => {
      const boardId = `f4-revoke-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: "F4 Revoke Board" });
      const share = await createShareLinkApi(ctx.ownerUrl, { board_id: boardId, role: "view" });
      const { client } = await connectAndHello({
        baseUrl: ctx.guestUrl,
        boardId,
        clientId: "guest-rev-1",
        headers: makeGuestHeaders({
          originSecret: ctx.originSecret,
          boardId,
          role: "view",
          jti: share.jti,
          exp: share.exp,
        }),
      });
      try {
        const rev = await revokeShareLinkApi(ctx.ownerUrl, { jti: share.jti });
        assertEqual(rev.ok, true, "revoke ok");
        const code = await client.waitForClose(5000);
        assertEqual(code, 4003, "Expected WS close code 4003 on live revocation");
        const active = asArray(
          asRecord((await httpJson(`${ctx.ownerUrl}/api/share?board_id=${boardId}`)).body, "shares").links,
          "links",
        );
        assertEqual(active.length, 0, "Revoked link still listed active");
      } finally {
        client.close();
      }
    },
  },
];
