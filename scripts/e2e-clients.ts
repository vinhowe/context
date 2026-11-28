import { handleWorkerRequest, type WorkerEnv } from "../apps/canvas-share-worker/src/index.ts";
import { SHARE_COOKIE_NAME, type ShareClaims, signShareTokenFromSeed } from "../apps/canvas-share-worker/src/token.ts";
import {
  asArray,
  asBoolean,
  asNumber,
  asRecord,
  asString,
  isArray,
  isRecord,
  isString,
  parseJsonUnknown,
} from "./e2e-types.ts";

export { SHARE_COOKIE_NAME, type ShareClaims, type WorkerEnv };

export interface HttpJsonResult {
  status: number;
  headers: Headers;
  body: unknown;
  rawText: string;
}

export interface McpToolResult {
  isError: boolean;
  text: string;
  structured: Record<string, unknown> | null;
}

export async function httpJson(url: string, init?: RequestInit): Promise<HttpJsonResult> {
  const res = await fetch(url, init);
  const rawText = await res.text();
  let body: unknown = null;
  if (rawText.trim().length > 0) {
    try {
      body = parseJsonUnknown(rawText, `HTTP ${res.status} ${url}`);
    } catch {
      body = rawText;
    }
  }
  return { status: res.status, headers: res.headers, body, rawText };
}

export async function mcpRpc(
  baseUrl: string,
  method: string,
  params: Record<string, unknown> = {},
  token?: string,
): Promise<{ status: number; result: Record<string, unknown> | null; error: Record<string, unknown> | null }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await httpJson(`${baseUrl}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const rec = isRecord(res.body) ? res.body : {};
  return {
    status: res.status,
    result: isRecord(rec.result) ? rec.result : null,
    error: isRecord(rec.error) ? rec.error : null,
  };
}

export async function mcpToolCall(
  baseUrl: string,
  name: string,
  args: Record<string, unknown>,
  token?: string,
): Promise<McpToolResult> {
  const rpc = await mcpRpc(baseUrl, "tools/call", { name, arguments: args }, token);
  if (rpc.status !== 200 || !rpc.result) {
    throw new Error(`MCP ${name} failed: status=${rpc.status}, error=${JSON.stringify(rpc.error)}`);
  }
  const content = isArray(rpc.result.content) ? rpc.result.content : [];
  const first = isRecord(content[0]) ? content[0] : {};
  return {
    isError: rpc.result.isError === true,
    text: isString(first.text) ? first.text : "",
    structured: isRecord(rpc.result.structuredContent) ? rpc.result.structuredContent : null,
  };
}

export async function createShareLinkApi(
  ownerUrl: string,
  body: { board_id: string; role: "view" | "edit"; ttl_secs?: number; nickname?: string },
): Promise<{ url: string; jti: string; token: string; exp: number }> {
  const res = await httpJson(`${ownerUrl}/api/share`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status !== 201) {
    throw new Error(`POST /api/share returned ${res.status}: ${res.rawText}`);
  }
  const rec = asRecord(res.body, "CreateShareResponse");
  const url = asString(rec.url, "share.url");
  const idx = url.lastIndexOf("/s/");
  if (idx < 0) throw new Error(`Unexpected share URL format: ${url}`);
  return {
    url,
    jti: asString(rec.jti, "share.jti"),
    token: decodeURIComponent(url.slice(idx + 3)),
    exp: asNumber(rec.exp, "share.exp"),
  };
}

export async function revokeShareLinkApi(
  ownerUrl: string,
  body: { jti?: string; board_id?: string; revoke_all?: boolean },
): Promise<{ ok: boolean; revokedCount: number }> {
  const res = await httpJson(`${ownerUrl}/api/share/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status !== 200) {
    throw new Error(`POST /api/share/revoke returned ${res.status}: ${res.rawText}`);
  }
  const rec = asRecord(res.body, "RevokeShareResponse");
  return {
    ok: asBoolean(rec.ok, "revoke.ok"),
    revokedCount: asNumber(rec.revoked_count, "revoke.revoked_count"),
  };
}

export async function listShareLinksApi(ownerUrl: string, boardId: string): Promise<string[]> {
  const res = await httpJson(`${ownerUrl}/api/share?board_id=${encodeURIComponent(boardId)}`);
  if (res.status !== 200) throw new Error(`GET /api/share returned ${res.status}`);
  const rec = asRecord(res.body, "ListSharesResponse");
  const links = asArray(rec.links, "links");
  return links.map((l) => asString(asRecord(l, "link").jti, "link.jti"));
}

export function makeWorkerEnv(
  pubKeyB64: string,
  originSecret: string,
  revoked: Record<string, string> = {},
): WorkerEnv {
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
      get: (key) => Promise.resolve(revoked[key] ?? null),
    },
    ORIGIN_HOST: "canvas-origin-e2e.invalid",
    SHARE_VERIFY_KEYS_JSON: JSON.stringify({ k1: pubKeyB64 }),
    CF_ACCESS_CLIENT_ID: "e2e-cf-id",
    CF_ACCESS_CLIENT_SECRET: "e2e-cf-secret",
    ORIGIN_SHARED_SECRET: originSecret,
  };
}

export async function mintSignedShareToken(seedB64: string, claims: ShareClaims): Promise<string> {
  return signShareTokenFromSeed(claims, seedB64);
}

export async function invokeShareWorker(
  request: Request,
  env: WorkerEnv,
  opts?: { nowSecs?: number; originFetch?: typeof fetch },
): Promise<Response> {
  return handleWorkerRequest(request, env, opts);
}
