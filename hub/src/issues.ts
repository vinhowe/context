// Isolated HTTP doorway for the repo-backed issue store (`@context/issues`):
//   GET  /issues/ops?after=N         { ops, cursor }
//   POST /issues/ops  { ops }        append idempotent ops; { accepted, cursor }
//   GET  /issues/state               materialized { issues, copy, cursor }
//   GET  /issues/stream?after=N      Server-Sent Events live stream (POST + fs.watch)
//   PUT|GET|HEAD /issues/assets/<sha>.<ext>   isolated attachment blobs
// Completely separate from hub.db (personal notes) and personal AssetStore.
import { watch, type FSWatcher } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { assetMimeType, ISSUE_ASSET_NAME, type IssueStore } from "@context/issues";
import type { DeploymentRecord, DeploymentTracker, ViewerBuildHint } from "./deployments.ts";
import { serveFileWithRange } from "./range.ts";
import { normalizeOpDevice, type TailscaleResolver } from "./tailscale.ts";

export interface IssuesHttpContext {
  store: IssueStore;
  deployments: DeploymentTracker;
  tailscale?: TailscaleResolver;
}

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, HEAD, OPTIONS",
  "access-control-allow-headers": "content-type, range",
  "access-control-expose-headers": "content-range, accept-ranges, content-length",
};

const WATCH_DEBOUNCE_MS = 30;
const KEEPALIVE_MS = 25_000;

interface StreamClient {
  res: ServerResponse;
  cursor: number;
}

class IssueStreamHub {
  readonly store: IssueStore;
  private readonly clients = new Set<StreamClient>();
  private watcher: FSWatcher | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;

  constructor(store: IssueStore) {
    this.store = store;
  }

  subscribe(req: IncomingMessage, res: ServerResponse, after: number): void {
    res.writeHead(200, {
      ...CORS_HEADERS,
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const initial = this.store.opsAfter(after);
    const client: StreamClient = { res, cursor: initial.cursor };
    this.clients.add(client);
    if (!this.writeClient(client, `event: ops\ndata: ${JSON.stringify(initial)}\n\n`)) return;
    this.ensureWatching();
    const cleanup = (): void => {
      if (!this.clients.delete(client)) return;
      if (this.clients.size === 0) this.stopWatching();
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  }

  notify(): void {
    if (this.clients.size === 0) return;
    for (const client of [...this.clients]) {
      if (client.res.writableEnded || client.res.destroyed) {
        this.clients.delete(client);
        continue;
      }
      const next = this.store.opsAfter(client.cursor);
      if (next.ops.length === 0) continue;
      client.cursor = next.cursor;
      this.writeClient(client, `event: ops\ndata: ${JSON.stringify(next)}\n\n`);
    }
    if (this.clients.size === 0) this.stopWatching();
  }

  notifyDeployments(deployments: readonly DeploymentRecord[]): void {
    if (this.clients.size === 0) return;
    const frame = `event: deployments\ndata: ${JSON.stringify({ deployments })}\n\n`;
    for (const client of [...this.clients]) {
      this.writeClient(client, frame);
    }
    if (this.clients.size === 0) this.stopWatching();
  }

  close(): void {
    this.stopWatching();
    for (const client of [...this.clients]) {
      this.clients.delete(client);
      if (!client.res.writableEnded && !client.res.destroyed) {
        try {
          client.res.end();
        } catch {
          // Ignore shutdown write errors.
        }
      }
    }
  }

  private writeClient(client: StreamClient, frame: string): boolean {
    if (client.res.writableEnded || client.res.destroyed) {
      this.clients.delete(client);
      return false;
    }
    try {
      client.res.write(frame);
      return true;
    } catch {
      this.clients.delete(client);
      client.res.destroy();
      return false;
    }
  }

  private scheduleNotify(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.notify();
    }, WATCH_DEBOUNCE_MS);
    this.debounceTimer.unref();
  }

  private ensureWatching(): void {
    if (!this.watcher) {
      try {
        this.watcher = watch(this.store.dir, (_event, name) => {
          if (!name || name === "ops.jsonl") this.scheduleNotify();
        });
        this.watcher.on("error", () => {
          this.watcher?.close();
          this.watcher = null;
        });
        this.watcher.unref();
      } catch {
        this.watcher = null;
      }
    }
    if (!this.keepaliveTimer) {
      this.keepaliveTimer = setInterval(() => {
        for (const client of [...this.clients]) {
          this.writeClient(client, ": keepalive\n\n");
        }
        if (this.clients.size === 0) this.stopWatching();
      }, KEEPALIVE_MS);
      this.keepaliveTimer.unref();
    }
  }

  private stopWatching(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }
}

const streams = new WeakMap<IssueStore, IssueStreamHub>();

function streamFor(store: IssueStore): IssueStreamHub {
  let hub = streams.get(store);
  if (!hub) {
    hub = new IssueStreamHub(store);
    streams.set(store, hub);
  }
  return hub;
}

/** Tear down any active SSE clients, watchers, and keepalive timers for `store`. */
export function closeIssueStream(store: IssueStore): void {
  const hub = streams.get(store);
  if (!hub) return;
  hub.close();
  streams.delete(store);
}

function sendJson(res: ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, { ...CORS_HEADERS, "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function serveIssueAsset(store: IssueStore, name: string, req: IncomingMessage, res: ServerResponse): void {
  if (!store.assets.has(name)) {
    sendJson(res, 404, { error: "no such asset" });
    return;
  }
  const ext = name.slice(name.lastIndexOf(".") + 1);
  serveFileWithRange(req, res, {
    path: store.assets.path(name),
    contentType: assetMimeType(ext),
    headers: CORS_HEADERS,
  });
}

async function handleIssueAsset(
  store: IssueStore,
  req: IncomingMessage,
  res: ServerResponse,
  readBody: () => Promise<Buffer>,
): Promise<void> {
  const name = new URL(req.url ?? "/", "http://hub").pathname.slice("/issues/assets/".length);
  if (!ISSUE_ASSET_NAME.test(name)) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  if (req.method === "PUT") {
    const ok = store.assets.put(name, await readBody());
    sendJson(res, ok ? 201 : 400, ok ? { ok: true } : { error: "hash mismatch" });
    return;
  }
  if (req.method === "GET" || req.method === "HEAD") {
    serveIssueAsset(store, name, req, res);
    return;
  }
  sendJson(res, 405, { error: "method" });
}

async function postOps(
  ctx: IssuesHttpContext,
  req: IncomingMessage,
  res: ServerResponse,
  readBody: () => Promise<Buffer>,
): Promise<void> {
  const parsed: unknown = JSON.parse((await readBody()).toString("utf8"));
  const ops = typeof parsed === "object" && parsed !== null && "ops" in parsed ? parsed.ops : undefined;
  if (!Array.isArray(ops)) {
    sendJson(res, 400, { error: "expected { ops: [...] }" });
    return;
  }
  const peer = ctx.tailscale ? await ctx.tailscale.resolveRequest(req) : null;
  const normalized = peer ? ops.map((op) => normalizeOpDevice(op, peer)) : ops;
  const { fresh, accepted, cursor } = ctx.store.append(normalized);
  if (fresh.length > 0) streamFor(ctx.store).notify();
  sendJson(res, 200, { accepted, cursor });
}

function getOps(store: IssueStore, url: URL, res: ServerResponse): void {
  const after = Math.max(0, Number(url.searchParams.get("after") ?? 0) || 0);
  sendJson(res, 200, store.opsAfter(after));
}

function getState(store: IssueStore, res: ServerResponse): void {
  const { cursor } = store.opsAfter(Number.MAX_SAFE_INTEGER);
  sendJson(res, 200, {
    issues: [...store.project().values()],
    copy: [...store.projectCopy().values()],
    cursor,
  });
}

function getStream(store: IssueStore, url: URL, req: IncomingMessage, res: ServerResponse): void {
  const after = Math.max(0, Number(url.searchParams.get("after") ?? 0) || 0);
  streamFor(store).subscribe(req, res, after);
}

function viewerHintFromUrl(url: URL): ViewerBuildHint | undefined {
  const hint: ViewerBuildHint = {};
  const app = url.searchParams.get("app");
  const runningSha = url.searchParams.get("runningSha");
  const rawStaged = url.searchParams.get("stagedSha");
  if (app) hint.app = app;
  if (runningSha) hint.runningSha = runningSha;
  if (rawStaged !== null) hint.stagedSha = rawStaged || null;
  return Object.keys(hint).length > 0 ? hint : undefined;
}

function trimmedHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function bodyOriginOf(parsed: unknown): string | undefined {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  return trimmedHeader((parsed as { origin?: string }).origin);
}

function refererOriginOf(referer: string | undefined): string | undefined {
  if (!referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return undefined;
  }
}

function requestDeploymentOrigin(req: IncomingMessage, parsed: unknown): string | undefined {
  return (
    trimmedHeader(req.headers.origin) ?? bodyOriginOf(parsed) ?? refererOriginOf(trimmedHeader(req.headers.referer))
  );
}

async function postDeployment(
  ctx: IssuesHttpContext,
  req: IncomingMessage,
  res: ServerResponse,
  readBody: () => Promise<Buffer>,
): Promise<void> {
  const parsed: unknown = JSON.parse((await readBody()).toString("utf8"));
  const peer = ctx.tailscale ? await ctx.tailscale.resolveRequest(req) : null;
  const origin = requestDeploymentOrigin(req, parsed);
  const outcome = ctx.deployments.upsert(parsed, peer, origin);
  if (outcome.status === "invalid") {
    sendJson(res, 400, { error: "expected { app, runningSha, stagedSha?, device? }" });
    return;
  }
  if (outcome.status === "ignored") {
    sendJson(res, 200, { ok: true, ignored: true, reason: outcome.reason });
    return;
  }
  streamFor(ctx.store).notifyDeployments(ctx.deployments.list());
  sendJson(res, 200, { ok: true, deployment: outcome.deployment });
}

function getVerifyStatus(ctx: IssuesHttpContext, url: URL, res: ServerResponse): void {
  const viewer = viewerHintFromUrl(url);
  sendJson(res, 200, {
    deployments: ctx.deployments.list(),
    statuses: ctx.deployments.verifyStatuses(ctx.store.project(), viewer),
  });
}

function getBuildInfo(ctx: IssuesHttpContext, url: URL, res: ServerResponse): void {
  const sha = url.searchParams.get("sha") ?? "";
  const app = url.searchParams.get("app") ?? undefined;
  const info = ctx.deployments.buildInfo(sha, ctx.store.project(), app);
  if (!info) {
    sendJson(res, 400, { error: "expected valid sha query param" });
    return;
  }
  sendJson(res, 200, info);
}

interface IssueRouteCall {
  readonly ctx: IssuesHttpContext;
  readonly url: URL;
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly readBody: () => Promise<Buffer>;
}

type IssueRouteHandler = (call: IssueRouteCall) => void | Promise<void>;

const ISSUE_ROUTES: Readonly<Record<string, IssueRouteHandler>> = {
  "GET /issues/ops": (c) => getOps(c.ctx.store, c.url, c.res),
  "POST /issues/ops": (c) => postOps(c.ctx, c.req, c.res, c.readBody),
  "GET /issues/state": (c) => getState(c.ctx.store, c.res),
  "GET /issues/stream": (c) => getStream(c.ctx.store, c.url, c.req, c.res),
  "GET /issues/deployments": (c) => sendJson(c.res, 200, { deployments: c.ctx.deployments.list() }),
  "POST /issues/deployments": (c) => postDeployment(c.ctx, c.req, c.res, c.readBody),
  "GET /issues/verify-status": (c) => getVerifyStatus(c.ctx, c.url, c.res),
  "GET /issues/build-info": (c) => getBuildInfo(c.ctx, c.url, c.res),
};

async function dispatchIssuesRoute(
  ctx: IssuesHttpContext,
  req: IncomingMessage,
  res: ServerResponse,
  readBody: () => Promise<Buffer>,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://hub");
  const key = `${req.method ?? "GET"} ${url.pathname}`;
  const handler = ISSUE_ROUTES[key];
  if (handler) await handler({ ctx, url, req, res, readBody });
  else sendJson(res, 404, { error: "not found" });
}

/** Handle `/issues/*` requests; returns true if handled, false otherwise. */
export async function handleIssuesHttp(
  ctx: IssuesHttpContext,
  req: IncomingMessage,
  res: ServerResponse,
  readBody: () => Promise<Buffer>,
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://hub");
  if (!url.pathname.startsWith("/issues/")) return false;
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return true;
  }
  if (url.pathname.startsWith("/issues/assets/")) {
    await handleIssueAsset(ctx.store, req, res, readBody);
    return true;
  }
  await dispatchIssuesRoute(ctx, req, res, readBody);
  return true;
}
