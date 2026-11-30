import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  request as httpRequest,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { waitForCanvasBoot } from "../e2e-cdp.ts";
import { createShareLinkApi } from "../e2e-clients.ts";
import { makeGuestHeaders } from "../e2e-sync-client.ts";
import { type CdpSession, type PageLaunchOpts, type TestContext } from "../e2e-types.ts";
import { waitForFontsLoaded } from "./inspect.ts";

interface Slice5GuestProxyOpts {
  webUrl: string;
  guestUrl: string;
  originSecret: string;
  boardId: string;
  role: "view" | "edit";
  jti: string;
  exp: number;
  nickname?: string;
}

export interface Slice5GuestSession {
  cdp: CdpSession;
  proxyUrl: string;
  share: { url: string; jti: string; token: string; exp: number };
  setRevoked: (revoked: boolean) => void;
}

function sendJson(res: ServerResponse, status: number, payload: Record<string, unknown>): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

function forwardHttp(
  req: IncomingMessage,
  res: ServerResponse,
  targetBase: string,
  extraHeaders: Record<string, string> = {},
): void {
  const target = new URL(targetBase);
  const headers: IncomingHttpHeaders = { ...req.headers, ...extraHeaders, host: target.host };
  const upReq = httpRequest(
    { hostname: target.hostname, port: Number(target.port), path: req.url ?? "/", method: req.method, headers },
    (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    },
  );
  upReq.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end("Bad Gateway");
  });
  req.pipe(upReq);
}

function forwardGuestWs(opts: {
  req: IncomingMessage;
  socket: Duplex;
  head: Buffer;
  proxyOpts: Slice5GuestProxyOpts;
  sockets: Set<Duplex>;
}): void {
  const { req, socket, head, proxyOpts, sockets } = opts;
  const target = new URL(proxyOpts.guestUrl);
  const guestHeaders = makeGuestHeaders(proxyOpts);
  const upReq = httpRequest({
    hostname: target.hostname,
    port: Number(target.port),
    path: req.url ?? "/",
    method: "GET",
    headers: { ...req.headers, ...guestHeaders, host: target.host },
  });
  upReq.on("upgrade", (upRes, upSocket, upHead) => {
    sockets.add(upSocket);
    upSocket.on("close", () => sockets.delete(upSocket));
    const lines = ["HTTP/1.1 101 Switching Protocols"];
    for (const [k, v] of Object.entries(upRes.headers)) {
      if (v !== undefined) lines.push(`${k}: ${Array.isArray(v) ? v.join(", ") : v}`);
    }
    socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (upHead.length > 0) socket.write(upHead);
    if (head.length > 0) upSocket.write(head);
    upSocket.pipe(socket);
    socket.pipe(upSocket);
    socket.on("error", () => upSocket.destroy());
    upSocket.on("error", () => socket.destroy());
  });
  upReq.on("response", (upRes) => {
    upRes.resume();
    socket.write(`HTTP/1.1 ${upRes.statusCode ?? 403} Rejected\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  });
  upReq.on("error", () => socket.destroy());
  upReq.end();
}

function handleBlobRequest(opts: {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  proxyOpts: Slice5GuestProxyOpts;
  revoked: boolean;
}): void {
  const { req, res, url, proxyOpts, revoked } = opts;
  if (revoked) {
    sendJson(res, 401, { error: "unauthorized" });
    return;
  }
  const boardParam = url.searchParams.get("board");
  if (boardParam !== proxyOpts.boardId) {
    sendJson(res, 403, { error: "forbidden_board" });
    return;
  }
  forwardHttp(req, res, proxyOpts.guestUrl, makeGuestHeaders(proxyOpts));
}

async function startGuestBlobProxy(
  proxyOpts: Slice5GuestProxyOpts,
): Promise<{ url: string; setRevoked: (v: boolean) => void; close: () => Promise<void> }> {
  let revoked = false;
  const sockets = new Set<Duplex>();
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/api/session") {
      if (revoked) sendJson(res, 401, { error: "unauthorized" });
      else sendJson(res, 200, { guest: true, board_id: proxyOpts.boardId, role: proxyOpts.role, exp: proxyOpts.exp });
      return;
    }
    if (url.pathname.startsWith("/api/blobs/")) {
      handleBlobRequest({ req, res, url, proxyOpts, revoked });
      return;
    }
    const isGuestRoute =
      url.pathname.startsWith("/api/") || url.pathname.startsWith("/mcp") || url.pathname.startsWith("/health");
    forwardHttp(req, res, isGuestRoute ? proxyOpts.guestUrl : proxyOpts.webUrl);
  });
  server.on("connection", (sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
  });
  server.on("upgrade", (req, socket, head) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    if (revoked || !new URL(req.url ?? "/", "http://127.0.0.1").pathname.startsWith("/ws/board/")) {
      socket.destroy();
      return;
    }
    forwardGuestWs({ req, socket, head, proxyOpts, sockets });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    setRevoked: (v) => {
      revoked = v;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

export async function openSlice5GuestPage(
  ctx: TestContext,
  boardId: string,
  opts: PageLaunchOpts = {},
): Promise<Slice5GuestSession> {
  const role = opts.guestRole ?? "view";
  const share = await createShareLinkApi(ctx.ownerUrl, { board_id: boardId, role });
  const proxy = await startGuestBlobProxy({
    webUrl: ctx.webUrl,
    guestUrl: ctx.guestUrl,
    originSecret: ctx.originSecret,
    boardId,
    role,
    jti: share.jti,
    exp: share.exp,
  });
  const cdp = await ctx.openPage({ ...opts, url: `${proxy.url}/?board=${encodeURIComponent(boardId)}&guest=1` });
  const origClose = cdp.close;
  cdp.close = async () => {
    try {
      await origClose();
    } finally {
      await proxy.close();
    }
  };
  try {
    await waitForCanvasBoot(cdp);
    await waitForFontsLoaded(cdp, 1);
    return { cdp, proxyUrl: proxy.url, share, setRevoked: proxy.setRevoked };
  } catch (err) {
    await cdp.close();
    throw err;
  }
}
