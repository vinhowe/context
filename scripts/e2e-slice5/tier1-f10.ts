import {
  createBoardApi,
  createShareLinkApi,
  invokeShareWorker,
  makeWorkerEnv,
  mintSignedShareToken,
  SHARE_COOKIE_NAME,
} from "../e2e/clients.ts";
import { makeGuestHeaders } from "../e2e/sync-client.ts";
import { assertEqual, assertIncludes, assertOk } from "../e2e/types.ts";
import { seedNodeMcp } from "./canvas-ops.ts";
import {
  fetchBlobApi,
  makeMediaNode,
  makeSolidPng,
  makeValidJpeg,
  makeValidPdf,
  makeValidWebp,
  sha256Hex,
  uploadBlobOk,
} from "./media-fixtures.ts";
import { type Slice5TestCase } from "./types.ts";

function toRequestPath(input: string | URL | Request): string {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  return `${u.pathname}${u.search}`;
}

export const TIER1_F10: Slice5TestCase[] = [
  {
    id: "S5-F10-T1-1",
    tier: 1,
    features: ["F10"],
    title: "POST /api/blobs stores PNG, JPEG, WebP, and PDF keyed by lowercase sha256",
    smoke: true,
    run: async (ctx) => {
      const payloads: [Buffer, string][] = [
        [makeSolidPng(16, 16, [220, 40, 40, 255]), "image/png"],
        [makeValidJpeg(), "image/jpeg"],
        [makeValidWebp(), "image/webp"],
        [makeValidPdf(1), "application/pdf"],
      ];
      for (const [bytes, mime] of payloads) {
        const up = await uploadBlobOk(ctx.ownerUrl, bytes, mime);
        assertEqual(up.sha256, sha256Hex(bytes), `sha256 mismatch for ${mime}`);
        assertEqual(up.mime, mime, `mime mismatch for ${mime}`);
        assertEqual(up.byteLen, bytes.length, `byteLen mismatch for ${mime}`);
      }
    },
  },
  {
    id: "S5-F10-T1-2",
    tier: 1,
    features: ["F10"],
    title: "Duplicate /api/blobs upload deduplicates to identical sha256",
    smoke: false,
    run: async (ctx) => {
      const png = makeSolidPng(24, 24, [30, 180, 90, 255]);
      const first = await uploadBlobOk(ctx.ownerUrl, png, "image/png");
      const second = await uploadBlobOk(ctx.ownerUrl, png, "image/png");
      assertEqual(second.sha256, first.sha256, "Dedup sha256 mismatch");
    },
  },
  {
    id: "S5-F10-T1-3",
    tier: 1,
    features: ["F10"],
    title: "Owner GET /api/blobs/:hash returns exact bytes with immutable and nosniff headers",
    smoke: false,
    run: async (ctx) => {
      const png = makeSolidPng(20, 20, [50, 100, 240, 255]);
      const up = await uploadBlobOk(ctx.ownerUrl, png, "image/png");
      const got = await fetchBlobApi(ctx.ownerUrl, up.sha256);
      assertEqual(got.status, 200, "GET /api/blobs/:hash");
      assertOk(got.bytes.equals(png), "Downloaded bytes differ from uploaded PNG");
      assertIncludes(got.headers.get("cache-control") ?? "", "immutable", "Cache-Control immutable");
      assertEqual(got.headers.get("x-content-type-options"), "nosniff", "X-Content-Type-Options");
    },
  },
  {
    id: "S5-F10-T1-4",
    tier: 1,
    features: ["F10"],
    title: "Board-scoped guest GET /api/blobs/:hash?board=A succeeds on guest port and Share Worker",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f10-guest-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const png = makeSolidPng(24, 24, [240, 160, 20, 255]);
      const up = await uploadBlobOk(ctx.ownerUrl, png, "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("m-guest", { x: 80, y: 80, sha256: up.sha256, kind: "image" }),
      );
      const share = await createShareLinkApi(ctx.ownerUrl, { board_id: boardId, role: "view" });
      const direct = await fetchBlobApi(ctx.guestUrl, up.sha256, {
        boardId,
        headers: makeGuestHeaders({
          originSecret: ctx.originSecret,
          boardId,
          role: "view",
          jti: share.jti,
          exp: share.exp,
        }),
      });
      assertEqual(direct.status, 200, "Guest port blob read");
      assertOk(direct.bytes.equals(png), "Guest blob bytes mismatch");
      const now = Math.floor(Date.now() / 1000);
      const tok = await mintSignedShareToken(ctx.shareSeedB64, {
        v: 1,
        b: boardId,
        r: "view",
        iat: now - 5,
        exp: now + 300,
        jti: share.jti,
        kid: "k1",
      });
      const env = makeWorkerEnv(ctx.sharePubKeyB64, ctx.originSecret);
      const wRes = await invokeShareWorker(
        new Request(`https://share.example/api/blobs/${up.sha256}?board=${boardId}`, {
          headers: { Cookie: `${SHARE_COOKIE_NAME}=${tok}` },
        }),
        env,
        { nowSecs: now, originFetch: (input, init) => fetch(new URL(toRequestPath(input), ctx.guestUrl), init) },
      );
      assertEqual(wRes.status, 200, "Share worker blob proxy");
    },
  },
  {
    id: "S5-F10-T1-5",
    tier: 1,
    features: ["F10"],
    title: "canvas-server blob store unit tests (GC, ref-count, board_blobs) pass",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-server", "blob");
    },
  },
];
