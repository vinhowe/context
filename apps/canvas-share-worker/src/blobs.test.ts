import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { describe, it } from "node:test";
import { handleWorkerRequest, type WorkerEnv } from "./index.ts";
import { base64UrlEncode, SHARE_COOKIE_NAME, type ShareClaims, signShareTokenFromSeed } from "./token.ts";

const TEST_SEED_B64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const NOW = 1_700_000_000;
const VALID_HASH = "a".repeat(64);

function derivePublicKeyB64(seedB64: string): string {
  const seed = Buffer.from(seedB64, "base64url");
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const priv = createPrivateKey({ key: Buffer.concat([pkcs8Prefix, seed]), format: "der", type: "pkcs8" });
  const spki = createPublicKey(priv).export({ format: "der", type: "spki" });
  return base64UrlEncode(new Uint8Array(spki.subarray(spki.length - 32)));
}

const TEST_PUBKEY_B64 = derivePublicKeyB64(TEST_SEED_B64);

function makeEnv(kvEntries: Record<string, string> = {}, overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    ASSETS: {
      fetch: () => Promise.resolve(new Response("unused", { status: 404 })),
    },
    SHARE_REVOCATIONS: {
      get: (key) => Promise.resolve(kvEntries[key] ?? null),
    },
    ORIGIN_HOST: "canvas-origin.example.test",
    SHARE_VERIFY_KEYS_JSON: JSON.stringify({ k1: TEST_PUBKEY_B64 }),
    CF_ACCESS_CLIENT_ID: "cf-client-id",
    CF_ACCESS_CLIENT_SECRET: "cf-client-secret",
    ORIGIN_SHARED_SECRET: "origin-secret-at-least-32-bytes-long!!",
    ...overrides,
  };
}

function sampleClaims(overrides: Partial<ShareClaims> = {}): ShareClaims {
  return {
    v: 1,
    b: "board-a",
    r: "view",
    iat: NOW - 10,
    exp: NOW + 3600,
    jti: "jti_blob_1",
    kid: "k1",
    n: "Ada",
    ...overrides,
  };
}

void describe("canvas-share-worker blob proxy", () => {
  void it("streams GET and HEAD blobs with clean origin headers and strict response security headers", async () => {
    const token = await signShareTokenFromSeed(sampleClaims({ r: "edit" }), TEST_SEED_B64);
    const env = makeEnv();
    const calls: { url: string; method: string; headers: Headers }[] = [];

    const mockFetch: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method ?? "GET", headers });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
          controller.enqueue(new Uint8Array([0x0d, 0x0a, 0x1a, 0x0a]));
          controller.close();
        },
      });
      return Promise.resolve(
        new Response(init?.method === "HEAD" ? null : body, {
          status: 200,
          headers: {
            "Content-Type": "image/png",
            "Content-Length": "8",
            "Cache-Control": "public, max-age=31536000, immutable",
          },
        }),
      );
    };

    const getRes = await handleWorkerRequest(
      new Request(`https://share.example.test/api/blobs/${VALID_HASH}?board=board-a&extra=ignored`, {
        method: "GET",
        headers: {
          Cookie: `${SHARE_COOKIE_NAME}=${token}`,
          "Tailscale-User-Login": "spoofed@attacker",
          "X-Canvas-Origin-Secret": "spoofed",
          "X-Canvas-Board-Id": "board-b",
          "X-Canvas-Guest": "0",
        },
      }),
      env,
      { nowSecs: NOW, originFetch: mockFetch },
    );

    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("Content-Type"), "image/png");
    assert.equal(getRes.headers.get("Content-Length"), "8");
    assert.equal(getRes.headers.get("Cache-Control"), "private, no-store");
    assert.equal(getRes.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(getRes.headers.get("Content-Security-Policy"), "sandbox; default-src 'none'");
    assert.equal(getRes.headers.get("X-Robots-Tag"), "noindex, nofollow");
    assert.equal(getRes.headers.get("Referrer-Policy"), "no-referrer");
    const bytes = new Uint8Array(await getRes.arrayBuffer());
    assert.deepEqual([...bytes], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    assert.equal(calls.length, 1);
    const reqCall = calls[0]!;
    assert.equal(reqCall.method, "GET");
    assert.equal(reqCall.url, `https://canvas-origin.example.test/api/blobs/${VALID_HASH}?board=board-a`);
    assert.equal(reqCall.headers.get("Cookie"), null);
    assert.equal(reqCall.headers.get("Tailscale-User-Login"), null);
    assert.equal(reqCall.headers.get("CF-Access-Client-Id"), "cf-client-id");
    assert.equal(reqCall.headers.get("CF-Access-Client-Secret"), "cf-client-secret");
    assert.equal(reqCall.headers.get("X-Canvas-Origin-Secret"), env.ORIGIN_SHARED_SECRET);
    assert.equal(reqCall.headers.get("X-Canvas-Guest"), "1");
    assert.equal(reqCall.headers.get("X-Canvas-Board-Id"), "board-a");
    assert.equal(reqCall.headers.get("X-Canvas-Role"), "edit");
    assert.equal(reqCall.headers.get("X-Canvas-Share-Jti"), "jti_blob_1");
    assert.equal(reqCall.headers.get("X-Canvas-Share-Exp"), String(NOW + 3600));

    const headRes = await handleWorkerRequest(
      new Request(`https://share.example.test/api/blobs/${VALID_HASH}?board=board-a`, {
        method: "HEAD",
        headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
      }),
      env,
      { nowSecs: NOW, originFetch: mockFetch },
    );
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get("Content-Length"), "8");
    assert.equal(headRes.body, null);
    assert.equal(calls[1]!.method, "HEAD");
  });

  void it("fails closed on invalid hashes, paths, methods, auth, revocations, and board queries", async () => {
    const token = await signShareTokenFromSeed(sampleClaims(), TEST_SEED_B64);
    const env = makeEnv();
    let originCalled = false;
    const neverFetch: typeof fetch = () => {
      originCalled = true;
      return Promise.resolve(new Response("unexpected", { status: 200 }));
    };

    for (const path of [
      "/api/blobs",
      "/api/blobs/",
      "/api/blobs/..",
      "/api/blobs/%2e%2e",
      `/api/blobs/${VALID_HASH}/extra`,
    ]) {
      const res = await handleWorkerRequest(
        new Request(`https://share.example.test${path}?board=board-a`, {
          headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
        }),
        env,
        { nowSecs: NOW, originFetch: neverFetch },
      );
      assert.equal(res.status, 404, `expected 404 for ${path}`);
    }

    for (const badHash of [
      "A".repeat(64),
      "a".repeat(63),
      "a".repeat(65),
      "g".repeat(64),
      `abc..${"a".repeat(59)}`,
      `..%2F${"a".repeat(59)}`,
    ]) {
      const res = await handleWorkerRequest(
        new Request(`https://share.example.test/api/blobs/${badHash}?board=board-a`, {
          headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
        }),
        env,
        { nowSecs: NOW, originFetch: neverFetch },
      );
      assert.equal(res.status, 400, `expected 400 for hash=${badHash}`);
      assert.equal(res.headers.get("Cache-Control"), "no-store");
    }

    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await handleWorkerRequest(
        new Request(`https://share.example.test/api/blobs/${VALID_HASH}?board=board-a`, {
          method,
          headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
        }),
        env,
        { nowSecs: NOW, originFetch: neverFetch },
      );
      assert.equal(res.status, 405);
    }

    const unauth = await handleWorkerRequest(
      new Request(`https://share.example.test/api/blobs/${VALID_HASH}?board=board-a`),
      env,
      { nowSecs: NOW, originFetch: neverFetch },
    );
    assert.equal(unauth.status, 401);

    const revoked = await handleWorkerRequest(
      new Request(`https://share.example.test/api/blobs/${VALID_HASH}?board=board-a`, {
        headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
      }),
      makeEnv({ "jti:jti_blob_1": "1" }),
      { nowSecs: NOW, originFetch: neverFetch },
    );
    assert.equal(revoked.status, 401);

    for (const query of ["", "?board=", "?board=board-b", "?board=board-a&board=board-b"]) {
      const res = await handleWorkerRequest(
        new Request(`https://share.example.test/api/blobs/${VALID_HASH}${query}`, {
          headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
        }),
        env,
        { nowSecs: NOW, originFetch: neverFetch },
      );
      assert.equal(res.status, 403, `expected 403 for query=${query}`);
    }

    const unconfigured = await handleWorkerRequest(
      new Request(`https://share.example.test/api/blobs/${VALID_HASH}?board=board-a`, {
        headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
      }),
      makeEnv({}, { ORIGIN_HOST: "" }),
      { nowSecs: NOW, originFetch: neverFetch },
    );
    assert.equal(unconfigured.status, 503);
    assert.equal(originCalled, false);
  });

  void it("cancels upstream body and hides error payloads on 403/404 from origin", async () => {
    const token = await signShareTokenFromSeed(sampleClaims(), TEST_SEED_B64);
    const env = makeEnv();
    let cancelled = false;

    const mockFetch: typeof fetch = () => {
      const body = new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true;
        },
      });
      return Promise.resolve(new Response(body, { status: 403 }));
    };

    const res = await handleWorkerRequest(
      new Request(`https://share.example.test/api/blobs/${VALID_HASH}?board=board-a`, {
        headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
      }),
      env,
      { nowSecs: NOW, originFetch: mockFetch },
    );
    assert.equal(res.status, 403);
    assert.equal(cancelled, true);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(await res.text(), "");
  });

  void it("proxies GET /api/snapshot/:id with CANV1 binary, ETag 304, and strict board scoping", async () => {
    const token = await signShareTokenFromSeed(sampleClaims(), TEST_SEED_B64);
    const env = makeEnv();
    const seen: { url: string; accept: string | null; inm: string | null }[] = [];

    const mockFetch: typeof fetch = (input, init) => {
      const hdrs = new Headers(init?.headers);
      seen.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
        accept: hdrs.get("Accept"),
        inm: hdrs.get("If-None-Match"),
      });
      if (hdrs.get("If-None-Match") === '"seq-24"') {
        return Promise.resolve(
          new Response(null, { status: 304, headers: { ETag: '"seq-24"', "X-Canvas-Server-Seq": "24" } }),
        );
      }
      return Promise.resolve(
        new Response(new Uint8Array([0x43, 0x41, 0x4e, 0x56, 1, 0, 0, 0, 0]), {
          status: 200,
          headers: {
            "Content-Type": "application/vnd.canvas.snapshot+lz4",
            ETag: '"seq-24"',
            "X-Canvas-Server-Seq": "24",
          },
        }),
      );
    };

    const ok = await handleWorkerRequest(
      new Request("https://share.example.test/api/snapshot/board-a", {
        headers: {
          Cookie: `${SHARE_COOKIE_NAME}=${token}`,
          Accept: "application/vnd.canvas.snapshot+lz4",
        },
      }),
      env,
      { nowSecs: NOW, originFetch: mockFetch },
    );
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("ETag"), '"seq-24"');
    assert.equal(ok.headers.get("Content-Type"), "application/vnd.canvas.snapshot+lz4");
    assert.equal((await ok.arrayBuffer()).byteLength, 9);

    const hit304 = await handleWorkerRequest(
      new Request("https://share.example.test/api/snapshot/board-a", {
        headers: {
          Cookie: `${SHARE_COOKIE_NAME}=${token}`,
          Accept: "application/vnd.canvas.snapshot+lz4",
          "If-None-Match": '"seq-24"',
        },
      }),
      env,
      { nowSecs: NOW, originFetch: mockFetch },
    );
    assert.equal(hit304.status, 304);
    assert.equal(seen[1]?.inm, '"seq-24"');

    const wrongBoard = await handleWorkerRequest(
      new Request("https://share.example.test/api/snapshot/board-b", {
        headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
      }),
      env,
      { nowSecs: NOW, originFetch: mockFetch },
    );
    assert.equal(wrongBoard.status, 403);
  });
});
