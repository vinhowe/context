import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { describe, it } from "node:test";
import { handleWorkerRequest, type WorkerEnv } from "./index.ts";
import {
  base64UrlEncode,
  SHARE_COOKIE_NAME,
  type ShareClaims,
  signShareTokenFromSeed,
  verifyShareToken,
} from "./token.ts";

// Deterministic 32-byte Ed25519 test seed (matching Rust unit test `AAECAwQ...`).
const TEST_SEED_B64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const NOW = 1_700_000_000;

function derivePublicKeyB64(seedB64: string): string {
  const seed = Buffer.from(seedB64, "base64url");
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const priv = createPrivateKey({ key: Buffer.concat([pkcs8Prefix, seed]), format: "der", type: "pkcs8" });
  const spki = createPublicKey(priv).export({ format: "der", type: "spki" });
  // Last 32 bytes of Ed25519 SPKI DER are the raw compressed public key.
  return base64UrlEncode(new Uint8Array(spki.subarray(spki.length - 32)));
}

const TEST_PUBKEY_B64 = derivePublicKeyB64(TEST_SEED_B64);

function makeEnv(kvEntries: Record<string, string> = {}): WorkerEnv {
  return {
    ASSETS: {
      fetch: () =>
        Promise.resolve(
          new Response("<!doctype html><html><body>Canvas</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
        ),
    },
    SHARE_REVOCATIONS: {
      get: (key) => Promise.resolve(kvEntries[key] ?? null),
    },
    ORIGIN_HOST: "canvas-origin.example.test",
    SHARE_VERIFY_KEYS_JSON: JSON.stringify({ k1: TEST_PUBKEY_B64 }),
    CF_ACCESS_CLIENT_ID: "cf-client-id",
    CF_ACCESS_CLIENT_SECRET: "cf-client-secret",
    ORIGIN_SHARED_SECRET: "origin-secret-at-least-32-bytes-long!!",
  };
}

function sampleClaims(overrides: Partial<ShareClaims> = {}): ShareClaims {
  return {
    v: 1,
    b: "home",
    r: "view",
    iat: NOW - 10,
    exp: NOW + 3600,
    jti: "jti_test_1",
    kid: "k1",
    n: "Ada",
    ...overrides,
  };
}

void describe("canvas-share-worker", () => {
  void it("verifies valid Ed25519 token with public key only and rejects tampered or expired tokens", async () => {
    const claims = sampleClaims();
    const token = await signShareTokenFromSeed(claims, TEST_SEED_B64);
    const verified = await verifyShareToken(token, JSON.stringify({ k1: TEST_PUBKEY_B64 }), NOW);
    assert.deepEqual(verified, claims);

    const expired = await verifyShareToken(token, JSON.stringify({ k1: TEST_PUBKEY_B64 }), NOW + 3600);
    assert.equal(expired, null);

    const tampered = await verifyShareToken(`${token}x`, JSON.stringify({ k1: TEST_PUBKEY_B64 }), NOW);
    assert.equal(tampered, null);
  });

  void it("blocks owner-only routes even with a valid guest cookie", async () => {
    const token = await signShareTokenFromSeed(sampleClaims(), TEST_SEED_B64);
    const env = makeEnv();
    for (const path of [
      "/mcp",
      "/mcp/call",
      "/health",
      "/api/boards",
      "/api/boards/",
      "/api/boards/home",
      "/api/folders",
      "/api/folders/",
      "/api/folders/f1",
      "/api/search",
      "/api/search/",
      "/api/search?q=test",
      "/api/prefs",
      "/api/share",
      "/api/share/revoke",
    ]) {
      for (const method of ["GET", "HEAD"]) {
        const res = await handleWorkerRequest(
          new Request(`https://share.example.test${path}`, {
            method,
            headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
          }),
          env,
          { nowSecs: NOW },
        );
        assert.equal(res.status, 404, `expected 404 for ${method} ${path}`);
      }
      for (const method of ["POST", "PATCH", "DELETE"]) {
        const res = await handleWorkerRequest(
          new Request(`https://share.example.test${path}`, {
            method,
            headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
          }),
          env,
          { nowSecs: NOW },
        );
        assert.equal(res.status, 405, `expected 405 for ${method} ${path}`);
      }
    }
  });

  void it("returns 401 on / without cookie and sets HttpOnly cookie on /s/<token>", async () => {
    const env = makeEnv();
    const unauth = await handleWorkerRequest(new Request("https://share.example.test/"), env, { nowSecs: NOW });
    assert.equal(unauth.status, 401);

    const token = await signShareTokenFromSeed(sampleClaims(), TEST_SEED_B64);
    const entry = await handleWorkerRequest(new Request(`https://share.example.test/s/${token}`), env, {
      nowSecs: NOW,
    });
    assert.equal(entry.status, 302);
    assert.equal(entry.headers.get("Location"), "/?board=home&guest=1");
    const cookie = entry.headers.get("Set-Cookie") ?? "";
    assert.ok(cookie.includes(`${SHARE_COOKIE_NAME}=${token}`));
    assert.ok(cookie.includes("HttpOnly"));
    assert.ok(cookie.includes("Secure"));
    assert.ok(cookie.includes("SameSite=Lax"));

    const doc = await handleWorkerRequest(
      new Request("https://share.example.test/?board=home&guest=1", {
        headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
      }),
      env,
      { nowSecs: NOW },
    );
    assert.equal(doc.status, 200);
    assert.equal(doc.headers.get("Cache-Control"), "no-store");
  });

  void it("enforces board scoping, revocation, and strict WS header allowlist", async () => {
    const token = await signShareTokenFromSeed(sampleClaims({ b: "board-a", r: "edit", n: "Grace" }), TEST_SEED_B64);
    const env = makeEnv();

    let capturedUrl = "";
    let capturedHeaders: Headers | null = null;
    const mockFetch: typeof fetch = (input, init) => {
      capturedUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      capturedHeaders = new Headers(init?.headers);
      return Promise.resolve(new Response("ok", { status: 200 }));
    };

    // Cross-board WS rejected with 403 and never touches originFetch.
    const wrongBoard = await handleWorkerRequest(
      new Request("https://share.example.test/ws/board/board-b", {
        headers: {
          Upgrade: "websocket",
          Cookie: `${SHARE_COOKIE_NAME}=${token}`,
        },
      }),
      env,
      { nowSecs: NOW, originFetch: mockFetch },
    );
    assert.equal(wrongBoard.status, 403);
    assert.equal(capturedUrl, "");

    // Valid board WS forwards only allowlisted headers + injected Access/Origin headers.
    const okWs = await handleWorkerRequest(
      new Request("https://share.example.test/ws/board/board-a", {
        headers: {
          Upgrade: "websocket",
          Connection: "Upgrade",
          "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
          "Sec-WebSocket-Version": "13",
          "Tailscale-User-Login": "spoofed@attacker.test",
          "X-Canvas-Origin-Secret": "spoofed",
          Cookie: `${SHARE_COOKIE_NAME}=${token}`,
        },
      }),
      env,
      { nowSecs: NOW, originFetch: mockFetch },
    );
    assert.equal(okWs.status, 200);
    assert.equal(capturedUrl, "https://canvas-origin.example.test/ws/board/board-a");
    assert.equal(capturedHeaders!.get("Tailscale-User-Login"), null);
    assert.equal(capturedHeaders!.get("CF-Access-Client-Id"), "cf-client-id");
    assert.equal(capturedHeaders!.get("CF-Access-Client-Secret"), "cf-client-secret");
    assert.equal(capturedHeaders!.get("X-Canvas-Origin-Secret"), env.ORIGIN_SHARED_SECRET);
    assert.equal(capturedHeaders!.get("X-Canvas-Role"), "edit");
    assert.equal(capturedHeaders!.get("X-Canvas-Nickname"), "Grace");

    // Revoked JTI rejected with 401.
    const revokedEnv = makeEnv({ "jti:jti_test_1": "1" });
    const revokedRes = await handleWorkerRequest(
      new Request("https://share.example.test/api/session", {
        headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
      }),
      revokedEnv,
      { nowSecs: NOW },
    );
    assert.equal(revokedRes.status, 401);

    // Revoked board_epoch >= iat rejected with 401.
    const epochEnv = makeEnv({ "board_epoch:board-a": String(NOW - 10) });
    const epochRes = await handleWorkerRequest(
      new Request("https://share.example.test/api/session", {
        headers: { Cookie: `${SHARE_COOKIE_NAME}=${token}` },
      }),
      epochEnv,
      { nowSecs: NOW },
    );
    assert.equal(epochRes.status, 401);
  });
});
