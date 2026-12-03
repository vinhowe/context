import { handleBlobProxy, handleSnapshotProxy } from "./blobs.ts";
import { handleGuestMcp } from "./mcp.ts";
import {
  buildShareCookie,
  clearShareCookie,
  isValidBoardId,
  OPAQUE_V2_PREFIX,
  readShareCookie,
  type ShareClaims,
  verifyOpaqueV2Token,
  verifyShareToken,
} from "./token.ts";

export interface KvStore {
  get(key: string): Promise<string | null>;
}

export interface AssetFetcher {
  fetch(input: Request | URL | string, init?: RequestInit): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS: AssetFetcher;
  SHARE_REVOCATIONS: KvStore;
  ORIGIN_HOST: string;
  /** JSON map of `{ kid: base64url(ed25519_public_key_32b) }` — public keys only! */
  SHARE_VERIFY_KEYS_JSON: string;
  CF_ACCESS_CLIENT_ID: string;
  CF_ACCESS_CLIENT_SECRET: string;
  ORIGIN_SHARED_SECRET: string;
}

const WS_ALLOWED_HEADERS = [
  "upgrade",
  "connection",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-protocol",
  "sec-websocket-extensions",
] as const;

const BLOCKED_EXACT = new Set([
  "/mcp",
  "/health",
  "/api/boards",
  "/api/folders",
  "/api/search",
  "/api/prefs",
  "/api/share",
]);
const BLOCKED_PREFIXES = [
  "/mcp/",
  "/health/",
  "/api/boards/",
  "/api/folders/",
  "/api/search/",
  "/api/prefs/",
  "/api/share/",
];

function isBlockedRoute(path: string): boolean {
  return BLOCKED_EXACT.has(path) || BLOCKED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export function noStoreHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers(extra);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  return headers;
}

function unauthorizedPage(message: string, clearCookie = false): Response {
  const headers = noStoreHeaders({
    "Content-Type": "text/html; charset=utf-8",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  });
  if (clearCookie) headers.set("Set-Cookie", clearShareCookie());
  const html = `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Access Required</title><style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#111;color:#eee}main{max-width:26rem;padding:1.5rem;border:1px solid #333;border-radius:12px}h1{font-size:1rem;margin:0 0 .5rem}p{font-size:.875rem;color:#aaa;margin:0}</style><main><h1>Share link required</h1><p>${message}</p></main>`;
  return new Response(html, { status: 401, headers });
}

function jsonResponse(body: unknown, status: number, extra?: Record<string, string>): Response {
  const headers = noStoreHeaders({ "Content-Type": "application/json; charset=utf-8", ...extra });
  return new Response(JSON.stringify(body), { status, headers });
}

async function isRevoked(env: WorkerEnv, claims: ShareClaims): Promise<boolean> {
  try {
    const [jtiFlag, boardEpoch] = await Promise.all([
      env.SHARE_REVOCATIONS.get(`jti:${claims.jti}`),
      env.SHARE_REVOCATIONS.get(`board_epoch:${claims.b}`),
    ]);
    if (jtiFlag !== null) return true;
    if (boardEpoch !== null) {
      const epoch = Number(boardEpoch);
      if (Number.isFinite(epoch) && epoch >= claims.iat) return true;
    }
    return false;
  } catch {
    // Fail closed if revocation store cannot be checked.
    return true;
  }
}

export async function verifyActiveClaims(
  token: string | null,
  env: WorkerEnv,
  nowSecs: number,
): Promise<ShareClaims | null> {
  if (!token) return null;
  const claims = token.startsWith(OPAQUE_V2_PREFIX)
    ? await verifyOpaqueV2Token(token, env.SHARE_REVOCATIONS, nowSecs)
    : env.SHARE_VERIFY_KEYS_JSON
      ? await verifyShareToken(token, env.SHARE_VERIFY_KEYS_JSON, nowSecs)
      : null;
  if (!claims) return null;
  return (await isRevoked(env, claims)) ? null : claims;
}

async function handleShareEntry(tokenRaw: string, env: WorkerEnv, nowSecs: number): Promise<Response> {
  let token: string;
  try {
    token = decodeURIComponent(tokenRaw);
  } catch {
    return unauthorizedPage("This share link is malformed.", true);
  }
  const claims = await verifyActiveClaims(token, env, nowSecs);
  if (!claims) {
    return unauthorizedPage("This share link is invalid, expired, or has been revoked.", true);
  }
  const remaining = Math.max(1, claims.exp - nowSecs);
  const headers = noStoreHeaders({
    Location: `/?board=${encodeURIComponent(claims.b)}&guest=1`,
    "Set-Cookie": buildShareCookie(token, remaining),
  });
  return new Response(null, { status: 302, headers });
}

async function handleSessionApi(request: Request, env: WorkerEnv, nowSecs: number): Promise<Response> {
  const token = readShareCookie(request.headers.get("Cookie"));
  const claims = await verifyActiveClaims(token, env, nowSecs);
  if (!claims) {
    return jsonResponse({ error: "unauthorized" }, 401, token ? { "Set-Cookie": clearShareCookie() } : undefined);
  }
  return jsonResponse(
    {
      guest: true,
      board_id: claims.b,
      role: claims.r,
      mcp: claims.mcp === true,
      exp: claims.exp,
      nickname: claims.n ?? null,
    },
    200,
  );
}

async function handleSessionMcpApi(request: Request, url: URL, env: WorkerEnv, nowSecs: number): Promise<Response> {
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite !== "same-origin") {
    return jsonResponse({ error: "forbidden" }, 403);
  }
  const origin = request.headers.get("Origin");
  if (origin !== null && origin !== url.origin) {
    return jsonResponse({ error: "forbidden" }, 403);
  }
  const token = readShareCookie(request.headers.get("Cookie"));
  const claims = await verifyActiveClaims(token, env, nowSecs);
  if (!token || !claims) {
    return jsonResponse({ error: "unauthorized" }, 401, token ? { "Set-Cookie": clearShareCookie() } : undefined);
  }
  if (claims.mcp !== true) {
    return jsonResponse({ error: "mcp_not_enabled" }, 403);
  }
  return jsonResponse(
    {
      mcp_url: `${url.origin}/mcp`,
      token,
      board_id: claims.b,
      role: claims.r,
      exp: claims.exp,
    },
    200,
  );
}

function buildOriginWsHeaders(request: Request, claims: ShareClaims, env: WorkerEnv): Headers {
  const headers = new Headers();
  for (const name of WS_ALLOWED_HEADERS) {
    const val = request.headers.get(name);
    if (val !== null) headers.set(name, val);
  }
  headers.set("CF-Access-Client-Id", env.CF_ACCESS_CLIENT_ID);
  headers.set("CF-Access-Client-Secret", env.CF_ACCESS_CLIENT_SECRET);
  headers.set("X-Canvas-Origin-Secret", env.ORIGIN_SHARED_SECRET);
  headers.set("X-Canvas-Guest", "1");
  headers.set("X-Canvas-Board-Id", claims.b);
  headers.set("X-Canvas-Role", claims.r);
  headers.set("X-Canvas-Share-Jti", claims.jti);
  headers.set("X-Canvas-Share-Exp", String(claims.exp));
  if (claims.n) headers.set("X-Canvas-Nickname", claims.n);
  return headers;
}

export interface RequestContext {
  env: WorkerEnv;
  nowSecs: number;
  originFetch: typeof fetch;
}

export function isOriginConfigured(env: WorkerEnv): boolean {
  return Boolean(env.ORIGIN_HOST && env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET && env.ORIGIN_SHARED_SECRET);
}

function isSameOriginWsRequest(request: Request, url: URL): boolean {
  if (request.headers.get("Origin") !== url.origin) return false;
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  return fetchSite === null || fetchSite === "same-origin";
}

async function handleBoardWs(request: Request, url: URL, boardIdRaw: string, ctx: RequestContext): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Upgrade required", { status: 426, headers: noStoreHeaders() });
  }
  if (!isSameOriginWsRequest(request, url)) {
    return new Response("Forbidden", { status: 403, headers: noStoreHeaders() });
  }
  if (!isValidBoardId(boardIdRaw)) {
    return new Response("Invalid board", { status: 400, headers: noStoreHeaders() });
  }
  const token = readShareCookie(request.headers.get("Cookie"));
  const claims = await verifyActiveClaims(token, ctx.env, ctx.nowSecs);
  if (!claims) {
    return new Response("Unauthorized", { status: 401, headers: noStoreHeaders() });
  }
  if (claims.b !== boardIdRaw) {
    return new Response("Forbidden", { status: 403, headers: noStoreHeaders() });
  }
  if (!isOriginConfigured(ctx.env)) {
    return new Response("Origin not configured", { status: 503, headers: noStoreHeaders() });
  }
  const upstreamUrl = `https://${ctx.env.ORIGIN_HOST}/ws/board/${encodeURIComponent(boardIdRaw)}`;
  const headers = buildOriginWsHeaders(request, claims, ctx.env);
  return ctx.originFetch(upstreamUrl, { method: "GET", headers });
}

async function handleDocument(request: Request, url: URL, env: WorkerEnv, nowSecs: number): Promise<Response> {
  const token = readShareCookie(request.headers.get("Cookie"));
  const claims = await verifyActiveClaims(token, env, nowSecs);
  if (!claims) {
    return unauthorizedPage("Open a valid Context share link to view or collaborate on this board.", token !== null);
  }
  const assetUrl = new URL("/index.html", url.origin);
  const assetResp = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
  const headers = new Headers(assetResp.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  return new Response(assetResp.body, { status: assetResp.status, headers });
}

function stripPrefix(path: string, prefix: string): string | null {
  return path.startsWith(prefix) && path.length > prefix.length ? path.slice(prefix.length) : null;
}

async function dispatchAllowedPath(request: Request, url: URL, ctx: RequestContext): Promise<Response> {
  const path = url.pathname;
  const shareToken = stripPrefix(path, "/s/");
  if (shareToken) return handleShareEntry(shareToken, ctx.env, ctx.nowSecs);
  if (path === "/api/session") return handleSessionApi(request, ctx.env, ctx.nowSecs);
  if (path === "/api/session/mcp") {
    return new Response("Method not allowed", { status: 405, headers: noStoreHeaders({ Allow: "POST" }) });
  }
  const wsBoard = stripPrefix(path, "/ws/board/");
  if (wsBoard) return handleBoardWs(request, url, wsBoard, ctx);
  const blobHash = stripPrefix(path, "/api/blobs/");
  if (blobHash) return handleBlobProxy(request, url, blobHash, ctx);
  const snapBoard = stripPrefix(path, "/api/snapshot/");
  if (snapBoard) return handleSnapshotProxy(request, snapBoard, ctx);
  if (path === "/" || path === "/index.html") {
    return handleDocument(request, url, ctx.env, ctx.nowSecs);
  }
  return new Response("Not found", { status: 404, headers: noStoreHeaders() });
}

function dispatchPostPath(request: Request, url: URL, ctx: RequestContext): Promise<Response> | null {
  if (url.pathname === "/mcp") return handleGuestMcp(request, ctx);
  if (url.pathname === "/api/session/mcp") return handleSessionMcpApi(request, url, ctx.env, ctx.nowSecs);
  return null;
}

export async function handleWorkerRequest(
  request: Request,
  env: WorkerEnv,
  opts?: { nowSecs?: number; originFetch?: typeof fetch },
): Promise<Response> {
  const url = new URL(request.url);
  const originFetch: typeof fetch = opts?.originFetch ?? ((input, init) => fetch(input, init));
  const ctx: RequestContext = {
    env,
    nowSecs: opts?.nowSecs ?? Math.floor(Date.now() / 1000),
    originFetch,
  };
  if (request.method === "POST") {
    const postRes = dispatchPostPath(request, url, ctx);
    if (postRes) return postRes;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: noStoreHeaders() });
  }
  if (isBlockedRoute(url.pathname)) {
    return new Response("Not found", { status: 404, headers: noStoreHeaders() });
  }
  return dispatchAllowedPath(request, url, ctx);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleWorkerRequest(request, env);
  },
};
