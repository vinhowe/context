import {
  isOriginConfigured,
  noStoreHeaders,
  type RequestContext,
  verifyActiveClaims,
  type WorkerEnv,
} from "./index.ts";
import type { ShareClaims } from "./token.ts";

const MAX_MCP_BODY_BYTES = 256 * 1024;

function readBearerToken(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

function mcpErrorResponse(status: number, code: number, message: string): Response {
  const headers = noStoreHeaders({ "Content-Type": "application/json; charset=utf-8" });
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: null,
      error: { code, message },
    }),
    { status, headers },
  );
}

function buildOriginMcpHeaders(claims: ShareClaims, env: WorkerEnv): Headers {
  const headers = new Headers();
  headers.set("CF-Access-Client-Id", env.CF_ACCESS_CLIENT_ID);
  headers.set("CF-Access-Client-Secret", env.CF_ACCESS_CLIENT_SECRET);
  headers.set("X-Canvas-Origin-Secret", env.ORIGIN_SHARED_SECRET);
  headers.set("X-Canvas-Guest", "1");
  headers.set("X-Canvas-Board-Id", claims.b);
  headers.set("X-Canvas-Role", claims.r);
  headers.set("X-Canvas-Share-Mcp", "1");
  headers.set("X-Canvas-Share-Jti", claims.jti);
  headers.set("X-Canvas-Share-Exp", String(claims.exp));
  headers.set("Content-Type", "application/json");
  headers.set("Accept", "application/json");
  if (claims.n) headers.set("X-Canvas-Nickname", claims.n);
  return headers;
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<ArrayBuffer | null> {
  if (!request.body) return new ArrayBuffer(0);
  const reader = (request.body as ReadableStream<unknown>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      if (!(step.value instanceof Uint8Array)) continue;
      total += step.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(step.value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

/** Proxy board-scoped `POST /mcp` for Bearer-authenticated share tokens with `mcp: true` (never accepts cookies). */
export async function handleGuestMcp(request: Request, ctx: RequestContext): Promise<Response> {
  const token = readBearerToken(request.headers.get("Authorization"));
  if (!token) {
    return mcpErrorResponse(401, -32001, "missing Bearer share token");
  }
  const claims = await verifyActiveClaims(token, ctx.env, ctx.nowSecs);
  if (!claims) {
    return mcpErrorResponse(401, -32001, "invalid, expired, or revoked share token");
  }
  if (claims.mcp !== true) {
    return mcpErrorResponse(403, -32003, "share link does not grant MCP agent access");
  }
  if (!isOriginConfigured(ctx.env)) {
    return mcpErrorResponse(503, -32000, "origin not configured");
  }
  const contentLen = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(contentLen) && contentLen > MAX_MCP_BODY_BYTES) {
    return mcpErrorResponse(413, -32000, "request body exceeds 256 KB limit");
  }
  const bodyBuf = await readBoundedBody(request, MAX_MCP_BODY_BYTES);
  if (bodyBuf === null) {
    return mcpErrorResponse(413, -32000, "request body exceeds 256 KB limit");
  }

  const upstreamUrl = `https://${ctx.env.ORIGIN_HOST}/mcp`;
  const upstream = await ctx.originFetch(upstreamUrl, {
    method: "POST",
    headers: buildOriginMcpHeaders(claims, ctx.env),
    body: bodyBuf,
  });
  const headers = noStoreHeaders({
    "Content-Type": upstream.headers.get("Content-Type") ?? "application/json; charset=utf-8",
  });
  return new Response(upstream.body, { status: upstream.status, headers });
}
