import {
  buildOriginHeaders,
  isOriginConfigured,
  noStoreHeaders,
  type RequestContext,
  verifyActiveClaims,
} from "./index.ts";
import { isValidBoardId, readShareCookie, type ShareClaims } from "./token.ts";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function isAuthorizedBoardQuery(url: URL, expectedBoardId: string): boolean {
  const boards = url.searchParams.getAll("board");
  if (boards.length !== 1) return false;
  const board = boards[0];
  return board !== undefined && isValidBoardId(board) && board === expectedBoardId;
}

function buildBlobResponseHeaders(upstreamHeaders: Headers): Headers {
  const headers = noStoreHeaders();
  headers.set("Cache-Control", "private, no-store");
  headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
  headers.set("Content-Type", upstreamHeaders.get("Content-Type") ?? "application/octet-stream");
  const contentLength = upstreamHeaders.get("Content-Length");
  if (contentLength !== null) {
    headers.set("Content-Length", contentLength);
  }
  return headers;
}

export async function handleBlobProxy(
  request: Request,
  url: URL,
  hash: string,
  ctx: RequestContext,
): Promise<Response> {
  if (hash.includes("/")) {
    return new Response("Not found", { status: 404, headers: noStoreHeaders() });
  }
  if (!SHA256_HEX_RE.test(hash)) {
    return new Response("Invalid blob hash", { status: 400, headers: noStoreHeaders() });
  }
  const token = readShareCookie(request.headers.get("Cookie"));
  const claims = await verifyActiveClaims(token, ctx.env, ctx.nowSecs);
  if (!claims) {
    return new Response("Unauthorized", { status: 401, headers: noStoreHeaders() });
  }
  if (!isAuthorizedBoardQuery(url, claims.b)) {
    return new Response("Forbidden", { status: 403, headers: noStoreHeaders() });
  }
  if (!isOriginConfigured(ctx.env)) {
    return new Response("Origin not configured", { status: 503, headers: noStoreHeaders() });
  }
  const upstreamUrl = `https://${ctx.env.ORIGIN_HOST}/api/blobs/${hash}?board=${encodeURIComponent(claims.b)}`;
  const upstream = await ctx.originFetch(upstreamUrl, {
    method: request.method,
    headers: buildOriginHeaders(claims, ctx.env),
  });
  if (!upstream.ok) {
    await upstream.body?.cancel();
    return new Response(null, { status: upstream.status, headers: noStoreHeaders() });
  }
  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: buildBlobResponseHeaders(upstream.headers),
  });
}

function buildSnapshotResponseHeaders(upstreamHeaders: Headers): Headers {
  const headers = noStoreHeaders();
  headers.set("Cache-Control", "private, no-cache");
  const contentType = upstreamHeaders.get("Content-Type");
  if (contentType) headers.set("Content-Type", contentType);
  const etag = upstreamHeaders.get("ETag");
  if (etag) headers.set("ETag", etag);
  const seq = upstreamHeaders.get("X-Canvas-Server-Seq");
  if (seq) headers.set("X-Canvas-Server-Seq", seq);
  return headers;
}

async function authorizeSnapshotRequest(
  request: Request,
  boardIdRaw: string,
  ctx: RequestContext,
): Promise<ShareClaims | Response> {
  if (boardIdRaw.includes("/") || !isValidBoardId(boardIdRaw)) {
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
  return claims;
}

export async function handleSnapshotProxy(
  request: Request,
  boardIdRaw: string,
  ctx: RequestContext,
): Promise<Response> {
  const auth = await authorizeSnapshotRequest(request, boardIdRaw, ctx);
  if (auth instanceof Response) return auth;
  const originHeaders = buildOriginHeaders(auth, ctx.env);
  const accept = request.headers.get("Accept");
  if (accept) originHeaders.set("Accept", accept);
  const ifNoneMatch = request.headers.get("If-None-Match");
  if (ifNoneMatch) originHeaders.set("If-None-Match", ifNoneMatch);
  const upstreamUrl = `https://${ctx.env.ORIGIN_HOST}/api/snapshot/${encodeURIComponent(auth.b)}`;
  const upstream = await ctx.originFetch(upstreamUrl, { method: "GET", headers: originHeaders });
  if (upstream.status === 304) {
    await upstream.body?.cancel();
    return new Response(null, { status: 304, headers: buildSnapshotResponseHeaders(upstream.headers) });
  }
  if (!upstream.ok) {
    await upstream.body?.cancel();
    return new Response(null, { status: upstream.status, headers: noStoreHeaders() });
  }
  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: buildSnapshotResponseHeaders(upstream.headers),
  });
}
