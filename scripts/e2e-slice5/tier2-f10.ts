import {
  createBoardApi,
  createShareLinkApi,
  invokeShareWorker,
  makeWorkerEnv,
  mintSignedShareToken,
  revokeShareLinkApi,
  SHARE_COOKIE_NAME,
} from "../e2e/clients.ts";
import { makeGuestHeaders } from "../e2e/sync-client.ts";
import { assertEqual, assertOk } from "../e2e/types.ts";
import { seedNodeMcp } from "./canvas-ops.ts";
import {
  fetchBlobApi,
  makeCorruptPayload,
  makeMediaNode,
  makeOversizedPngBuffer,
  makeSolidPng,
  uploadBlobApi,
  uploadBlobOk,
} from "./media-fixtures.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER2_F10: Slice5TestCase[] = [
  {
    id: "S5-F10-T2-1",
    tier: 2,
    features: ["F10"],
    title: "POST /api/blobs rejects payload exceeding 25 MiB with HTTP 413",
    smoke: false,
    run: async (ctx) => {
      const oversized = makeOversizedPngBuffer();
      const res = await uploadBlobApi(ctx.ownerUrl, oversized, "image/png");
      assertEqual(res.status, 413, "Expected 413 Payload Too Large");
    },
  },
  {
    id: "S5-F10-T2-2",
    tier: 2,
    features: ["F10"],
    title: "POST /api/blobs rejects invalid MIME and mismatched magic bytes with HTTP 400",
    smoke: false,
    run: async (ctx) => {
      const badText = await uploadBlobApi(ctx.ownerUrl, makeCorruptPayload("text"), "text/plain");
      assertEqual(badText.status, 400, "Expected 400 for text/plain");
      const fakePng = await uploadBlobApi(ctx.ownerUrl, makeCorruptPayload("text"), "image/png");
      assertEqual(fakePng.status, 400, "Expected 400 for mismatched PNG magic");
    },
  },
  {
    id: "S5-F10-T2-3",
    tier: 2,
    features: ["F10"],
    title: "GET /api/blobs/:hash rejects malformed non-64-hex hashes cleanly",
    smoke: false,
    run: async (ctx) => {
      const r1 = await fetchBlobApi(ctx.ownerUrl, "not-a-sha256");
      assertOk(r1.status === 400 || r1.status === 404, `Expected 400/404 for bad hash, got ${r1.status}`);
      const r2 = await fetchBlobApi(ctx.ownerUrl, "z".repeat(64));
      assertOk(r2.status === 400 || r2.status === 404, `Expected 400/404 for non-hex hash, got ${r2.status}`);
    },
  },
  {
    id: "S5-F10-T2-4",
    tier: 2,
    features: ["F10"],
    title: "Cross-board guest blob request fails closed (403/404) on guest port and Share Worker",
    smoke: true,
    run: async (ctx) => {
      const boardA = `s5-f10-a-${Date.now()}`;
      const boardB = `s5-f10-b-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardA, title: boardA });
      await createBoardApi(ctx.ownerUrl, { id: boardB, title: boardB });
      const upB = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(16, 16, [255, 0, 0, 255]), "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardB,
        makeMediaNode("m-b", { x: 80, y: 80, sha256: upB.sha256, kind: "image" }),
      );
      const shareA = await createShareLinkApi(ctx.ownerUrl, { board_id: boardA, role: "view" });
      const direct = await fetchBlobApi(ctx.guestUrl, upB.sha256, {
        boardId: boardA,
        headers: makeGuestHeaders({
          originSecret: ctx.originSecret,
          boardId: boardA,
          role: "view",
          jti: shareA.jti,
          exp: shareA.exp,
        }),
      });
      assertOk(direct.status === 403 || direct.status === 404, `Cross-board guest blob leaked: ${direct.status}`);
      const now = Math.floor(Date.now() / 1000);
      const tokA = await mintSignedShareToken(ctx.shareSeedB64, {
        v: 1,
        b: boardA,
        r: "view",
        iat: now - 5,
        exp: now + 300,
        jti: shareA.jti,
        kid: "k1",
      });
      const env = makeWorkerEnv(ctx.sharePubKeyB64, ctx.originSecret);
      const wCross = await invokeShareWorker(
        new Request(`https://share.example/api/blobs/${upB.sha256}?board=${boardB}`, {
          headers: { Cookie: `${SHARE_COOKIE_NAME}=${tokA}` },
        }),
        env,
        { nowSecs: now },
      );
      assertEqual(wCross.status, 403, "Share worker allowed cross-board query");
    },
  },
  {
    id: "S5-F10-T2-5",
    tier: 2,
    features: ["F10"],
    title: "Guest blob request with missing origin secret or revoked JTI fails closed",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f10-rev-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(16, 16, [10, 10, 200, 255]), "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("m-rev", { x: 80, y: 80, sha256: up.sha256, kind: "image" }),
      );
      const noSecret = await fetchBlobApi(ctx.guestUrl, up.sha256, { boardId });
      assertOk(noSecret.status === 401 || noSecret.status === 403, `Missing secret allowed: ${noSecret.status}`);
      const share = await createShareLinkApi(ctx.ownerUrl, { board_id: boardId, role: "view" });
      await revokeShareLinkApi(ctx.ownerUrl, { jti: share.jti });
      const revokedRes = await fetchBlobApi(ctx.guestUrl, up.sha256, {
        boardId,
        headers: makeGuestHeaders({
          originSecret: ctx.originSecret,
          boardId,
          role: "view",
          jti: share.jti,
          exp: share.exp,
        }),
      });
      assertOk(
        revokedRes.status === 401 || revokedRes.status === 403,
        `Revoked share allowed blob: ${revokedRes.status}`,
      );
    },
  },
];
