// The sync hub: one append-only copy of every device's events, handed out in the order received.
//
// It doesn't interpret events (any JSON object with an id, a time and a type will do), so it
// never needs changing when the event vocabulary grows. Each stored event gets a sequence number
// in arrival order; a device asks for everything after the last number it has, then hears new
// events as they arrive. Devices push their own events until acknowledged; resending is harmless.
//
// WebSocket, at /sync (JSON messages):
//   → { t: "hello", device, after }   after: the last seq this device has (0 for none)
//   ← { t: "events", events, seq }    everything after `after`, then each new batch, live;
//                                      seq is the seq of the batch's last event
//   → { t: "push", events }           this device's new events
//   ← { t: "ack", ids }               stored (or already were)
// HTTP, for scripts and agents:
//   GET  /health                      { events, devices }
//   GET  /events?after=N              { events, seq }
//   POST /events  { events }          a push; { ids, seq }
//   PUT  /assets/<sha256>.<ext>       the bytes (must hash to the name); GET / HEAD likewise
import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";

export interface HubEvent {
  id: string;
  at: string;
  type: string;
  [k: string]: unknown;
}

export type ClientMessage = { t: "hello"; device: string; after: number } | { t: "push"; events: HubEvent[] };
export type HubMessage = { t: "events"; events: HubEvent[]; seq: number } | { t: "ack"; ids: string[] } | { t: "error"; message: string };

export interface HubOptions {
  dir: string;
  port?: number;
  host?: string;
  log?: (line: string) => void;
}

export interface Hub {
  port: number;
  close(): Promise<void>;
}

const MAX_BODY = 50 * 1024 * 1024;
const CHUNK = 1000;
const ASSET = /^\/assets\/([a-f0-9]{64})\.([a-z0-9]{1,8})$/;
const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

const isEvent = (e: unknown): e is HubEvent =>
  !!e &&
  typeof e === "object" &&
  typeof (e as HubEvent).id === "string" &&
  (e as HubEvent).id.length > 0 &&
  (e as HubEvent).id.length <= 64 &&
  typeof (e as HubEvent).at === "string" &&
  typeof (e as HubEvent).type === "string";

export async function createHub(opts: HubOptions): Promise<Hub> {
  const say = opts.log ?? ((l: string) => console.log(`[hub] ${l}`));
  mkdirSync(opts.dir, { recursive: true });
  const file = join(opts.dir, "events.jsonl");
  const assets = join(opts.dir, "assets");
  mkdirSync(assets, { recursive: true });

  // ---- the log ----
  const events: HubEvent[] = [];
  const ids = new Set<string>();
  if (existsSync(file)) {
    let bad = 0;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as unknown;
        if (isEvent(e) && !ids.has(e.id)) events.push(e), ids.add(e.id);
      } catch {
        bad++; // a torn last line from a crash mid-write
      }
    }
    if (bad) say(`skipped ${bad} unreadable line(s)`);
  }
  say(`${events.length} events in ${file}`);

  const sockets = new Map<WebSocket, { device?: string; ready: boolean }>();

  function send(ws: WebSocket, msg: HubMessage): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  function sendAfter(ws: WebSocket, after: number): void {
    const from = Math.max(0, Math.min(after, events.length));
    for (let i = from; i < events.length; i += CHUNK) {
      const batch = events.slice(i, i + CHUNK);
      send(ws, { t: "events", events: batch, seq: i + batch.length });
    }
  }

  /** Store what's new; broadcast it. Returns the ids taken (new or already held). */
  function accept(incoming: unknown[], from?: string): string[] {
    const valid = incoming.filter(isEvent);
    const fresh = valid.filter((e) => !ids.has(e.id) && (ids.add(e.id), true));
    if (fresh.length) {
      appendFileSync(file, fresh.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
      events.push(...fresh);
      const msg: HubMessage = { t: "events", events: fresh, seq: events.length };
      for (const [ws, s] of sockets) if (s.ready) send(ws, msg);
      say(`+${fresh.length} from ${from ?? "?"} (seq ${events.length})`);
    }
    return valid.map((e) => e.id);
  }

  // ---- http ----
  function json(res: ServerResponse, code: number, body: unknown): void {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  }

  function body(req: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const parts: Buffer[] = [];
      let size = 0;
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new Error("too large"));
          req.destroy();
        } else parts.push(c);
      });
      req.on("end", () => resolve(Buffer.concat(parts)));
      req.on("error", reject);
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://hub");
    const asset = ASSET.exec(url.pathname);
    if (asset) {
      const [, sha, ext] = asset;
      const path = join(assets, `${sha}.${ext}`);
      if (req.method === "PUT") {
        const bytes = await body(req);
        if (createHash("sha256").update(bytes).digest("hex") !== sha) return json(res, 400, { error: "hash mismatch" });
        if (!existsSync(path)) {
          writeFileSync(`${path}.tmp`, bytes);
          renameSync(`${path}.tmp`, path);
        }
        return json(res, 201, { ok: true });
      }
      if (req.method === "GET" || req.method === "HEAD") {
        if (!existsSync(path)) return json(res, 404, { error: "no such asset" });
        res.writeHead(200, { "content-type": TYPES[ext!] ?? "application/octet-stream", "content-length": statSync(path).size });
        if (req.method === "HEAD") return void res.end();
        return void createReadStream(path).pipe(res);
      }
      return json(res, 405, { error: "method" });
    }
    if (url.pathname === "/health") {
      const devices = [...sockets.values()].map((s) => s.device).filter(Boolean);
      return json(res, 200, { events: events.length, devices });
    }
    if (url.pathname === "/events" && req.method === "GET") {
      const after = Math.max(0, Number(url.searchParams.get("after") ?? 0) || 0);
      return json(res, 200, { events: events.slice(after), seq: events.length });
    }
    if (url.pathname === "/events" && req.method === "POST") {
      const parsed = JSON.parse((await body(req)).toString("utf8")) as { events?: unknown[] };
      if (!Array.isArray(parsed.events)) return json(res, 400, { error: "expected { events: [...] }" });
      const taken = accept(parsed.events, "http");
      return json(res, 200, { ids: taken, seq: events.length });
    }
    json(res, 404, { error: "not found" });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: Error) => {
      say(`http error: ${e.message}`);
      if (!res.headersSent) json(res, 400, { error: e.message });
    });
  });

  // ---- websocket ----
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY });
  server.on("upgrade", (req, socket, head) => {
    if (new URL(req.url ?? "/", "http://hub").pathname !== "/sync") return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });

  wss.on("connection", (ws: WebSocket & { alive?: boolean }) => {
    const s = { device: undefined as string | undefined, ready: false };
    sockets.set(ws, s);
    ws.alive = true;
    ws.on("pong", () => (ws.alive = true));
    ws.on("message", (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return send(ws, { t: "error", message: "not JSON" });
      }
      if (msg.t === "hello") {
        s.device = String(msg.device ?? "?");
        say(`${s.device} connected, has ${msg.after} of ${events.length}`);
        sendAfter(ws, Number(msg.after) || 0);
        s.ready = true;
      } else if (msg.t === "push" && Array.isArray(msg.events)) {
        send(ws, { t: "ack", ids: accept(msg.events, s.device) });
      } else {
        send(ws, { t: "error", message: "unknown message" });
      }
    });
    ws.on("close", () => {
      sockets.delete(ws);
      if (s.device) say(`${s.device} disconnected`);
    });
  });

  // Drop connections that stopped answering (a laptop that went to sleep mid-connection).
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients as Set<WebSocket & { alive?: boolean }>) {
      if (!ws.alive) {
        ws.terminate();
        continue;
      }
      ws.alive = false;
      ws.ping();
    }
  }, 30_000);

  await new Promise<void>((resolve) => server.listen(opts.port ?? 9330, opts.host ?? "0.0.0.0", resolve));
  const port = (server.address() as AddressInfo).port;
  say(`listening on ${opts.host ?? "0.0.0.0"}:${port}`);

  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(heartbeat);
        for (const ws of wss.clients) ws.terminate();
        wss.close();
        server.close(() => resolve());
      }),
  };
}
