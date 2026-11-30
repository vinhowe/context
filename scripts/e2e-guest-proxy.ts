import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  request as httpRequest,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { makeGuestHeaders } from "./e2e-sync-client.ts";

export interface GuestProxyOpts {
  webUrl: string;
  guestUrl: string;
  originSecret: string;
  boardId: string;
  role: "view" | "edit";
  jti: string;
  exp: number;
  nickname?: string;
}

export interface GuestProxyHandle {
  url: string;
  setRevoked: (revoked: boolean) => void;
  close: () => Promise<void>;
}

function sendJson(res: ServerResponse, status: number, payload: Record<string, unknown>): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

function isGuestServerRoute(pathname: string): boolean {
  return (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/") ||
    pathname === "/health" ||
    pathname.startsWith("/health/")
  );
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

function guestHeadersFor(opts: GuestProxyOpts): Record<string, string> {
  return makeGuestHeaders({
    originSecret: opts.originSecret,
    boardId: opts.boardId,
    role: opts.role,
    jti: opts.jti,
    exp: opts.exp,
    nickname: opts.nickname,
  });
}

function handleProxyHttp(req: IncomingMessage, res: ServerResponse, opts: GuestProxyOpts, revoked: boolean): void {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/api/session") {
    if (revoked) sendJson(res, 401, { error: "unauthorized" });
    else {
      sendJson(res, 200, {
        guest: true,
        board_id: opts.boardId,
        role: opts.role,
        exp: opts.exp,
        nickname: opts.nickname ?? "Guest",
      });
    }
    return;
  }
  if (url.pathname.startsWith("/api/blobs/")) {
    if (revoked) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    if (url.searchParams.get("board") !== opts.boardId) {
      sendJson(res, 403, { error: "forbidden_board" });
      return;
    }
  }
  const isGuest = isGuestServerRoute(url.pathname);
  forwardHttp(req, res, isGuest ? opts.guestUrl : opts.webUrl, isGuest ? guestHeadersFor(opts) : {});
}

function writeUpgradeResponse(socket: Duplex, headers: IncomingHttpHeaders, head: Buffer): void {
  const lines = ["HTTP/1.1 101 Switching Protocols"];
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    lines.push(`${k}: ${Array.isArray(v) ? v.join(", ") : v}`);
  }
  socket.write(`${lines.join("\r\n")}\r\n\r\n`);
  if (head.length > 0) socket.write(head);
}

function pipeUpgradeSockets(client: Duplex, upstream: Duplex): void {
  upstream.pipe(client);
  client.pipe(upstream);
  client.on("error", () => upstream.destroy());
  upstream.on("error", () => client.destroy());
  client.on("close", () => upstream.destroy());
  upstream.on("close", () => client.destroy());
}

function forwardGuestWs(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  ctx: { opts: GuestProxyOpts; sockets: Set<Duplex> },
): void {
  const { opts, sockets } = ctx;
  const guestTarget = new URL(opts.guestUrl);
  const guestHeaders = makeGuestHeaders({
    originSecret: opts.originSecret,
    boardId: opts.boardId,
    role: opts.role,
    jti: opts.jti,
    exp: opts.exp,
    nickname: opts.nickname,
  });
  const headers: IncomingHttpHeaders = { ...req.headers, ...guestHeaders, host: guestTarget.host };
  const upReq = httpRequest({
    hostname: guestTarget.hostname,
    port: Number(guestTarget.port),
    path: req.url ?? "/",
    method: "GET",
    headers,
  });
  upReq.on("upgrade", (upRes, upSocket, upHead) => {
    sockets.add(upSocket);
    upSocket.on("close", () => sockets.delete(upSocket));
    writeUpgradeResponse(socket, upRes.headers, upHead);
    if (head.length > 0) upSocket.write(head);
    pipeUpgradeSockets(socket, upSocket);
  });
  upReq.on("response", (upRes) => {
    upRes.resume();
    socket.write(`HTTP/1.1 ${upRes.statusCode ?? 403} Rejected\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  });
  upReq.on("error", () => socket.destroy());
  upReq.end();
}

export async function startGuestProxy(opts: GuestProxyOpts): Promise<GuestProxyHandle> {
  let revoked = false;
  const sockets = new Set<Duplex>();

  const server = createServer((req, res) => {
    handleProxyHttp(req, res, opts, revoked);
  });

  server.on("connection", (sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
  });

  server.on("upgrade", (req, socket, head) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (!pathname.startsWith("/ws/board/")) {
      socket.destroy();
      return;
    }
    if (revoked) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    forwardGuestWs(req, socket, head, { opts, sockets });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  if (port <= 0) throw new Error("Failed to bind guest proxy port");

  return {
    url: `http://127.0.0.1:${port}`,
    setRevoked: (v: boolean) => {
      revoked = v;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
