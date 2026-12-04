// The hub's HTTP side, for scripts and agents (and asset transfer for devices), and link previews
// (GET /preview?url=, POST /preview: previews.ts).
import { createReadStream, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { IssueStore } from "@context/issues";
import type { DeploymentTracker } from "./deployments.ts";
import { handleIssuesHttp } from "./issues.ts";
import { ASSET_NAME, olderEnvelope } from "./protocol.ts";
import type { Previews, Said } from "./previews.ts";
import { pipeFileStream } from "./range.ts";
import type { AssetStore, EventStore } from "./store.ts";
import type { TailscaleResolver } from "./tailscale.ts";

export const MAX_BODY = 50 * 1024 * 1024;
const TYPES: Partial<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  jxl: "image/jxl",
  tiff: "image/tiff",
  ico: "image/x-icon",
  svg: "image/svg+xml",
};

export interface HttpContext {
  events: EventStore;
  assets: AssetStore;
  /** Isolated repo-backed issue store (issues.ts); never touches hub.db. */
  issues: IssueStore;
  /** Reported app deployments + git ancestry cache (deployments.ts). */
  deployments: DeploymentTracker;
  /** Store pushed events and tell connected devices; returns the ids taken. */
  accept: (incoming: unknown[], from: string) => string[];
  devices: () => string[];
  /** Link previews (previews.ts). */
  previews: Previews;
  /** Tailscale LocalAPI WhoIs resolver (tailscale.ts). */
  tailscale?: TailscaleResolver;
}

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function body(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    let settled = false;
    const ok = (buf: Buffer): void => {
      if (settled) return;
      settled = true;
      resolve(buf);
    };
    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on("data", (c: Buffer) => {
      if (settled) return;
      size += c.length;
      if (size > MAX_BODY) {
        fail(new Error("too large"));
        req.destroy();
      } else parts.push(c);
    });
    req.on("end", () => ok(Buffer.concat(parts)));
    req.on("error", fail);
    req.on("close", () => {
      if (!req.complete) fail(new Error("request aborted"));
    });
  });
}

async function asset(ctx: HttpContext, req: IncomingMessage, res: ServerResponse, name: string): Promise<void> {
  if (req.method === "PUT") {
    const ok = ctx.assets.put(name, await body(req));
    json(res, ok ? 201 : 400, ok ? { ok: true } : { error: "hash mismatch" });
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    json(res, 405, { error: "method" });
    return;
  }
  if (!ctx.assets.has(name)) {
    json(res, 404, { error: "no such asset" });
    return;
  }
  const path = ctx.assets.path(name);
  const type = TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": type, "content-length": statSync(path).size });
  if (req.method === "HEAD") return void res.end();
  pipeFileStream(createReadStream(path), res);
}

async function postEvents(ctx: HttpContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed: unknown = JSON.parse((await body(req)).toString("utf8"));
  const events = typeof parsed === "object" && parsed !== null && "events" in parsed ? parsed.events : undefined;
  if (!Array.isArray(events)) {
    json(res, 400, { error: "expected { events: [...] }" });
    return;
  }
  if (events.some(olderEnvelope)) {
    json(res, 400, { error: "facts with a v are the vocabulary before 2: this client needs updating" });
    return;
  }
  json(res, 200, { ids: ctx.accept(events as unknown[], "http"), seq: ctx.events.seq });
}

/** An http(s) address, or nothing (what's asked is checked, not trusted). */
function webUrl(v: unknown): string | null {
  if (typeof v !== "string" || !URL.canParse(v)) return null;
  const u = new URL(v);
  return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** What a page said of itself (POST /preview), its fields checked. */
function saidOf(v: Record<string, unknown>): Said {
  const str = (k: string): string | undefined => (typeof v[k] === "string" && v[k] ? v[k].slice(0, 2000) : undefined);
  const [title, description, site] = [str("title"), str("description"), str("site")];
  const image = webUrl(v.image);
  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(site ? { site } : {}),
    ...(image ? { image } : {}),
  };
}

async function preview(ctx: HttpContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (req.method === "GET") {
    const asked = webUrl(url.searchParams.get("url"));
    if (asked) json(res, 200, await ctx.previews.of(asked));
    else json(res, 400, { error: "expected ?url=<an http(s) address>" });
    return;
  }
  const v: unknown = JSON.parse((await body(req)).toString("utf8"));
  const asked = isRecord(v) ? webUrl(v.url) : null;
  if (isRecord(v) && asked) json(res, 200, await ctx.previews.said(asked, saidOf(v)));
  else json(res, 400, { error: "expected { url, title?, description?, image?, site? }" });
}

type Route = (ctx: HttpContext, req: IncomingMessage, res: ServerResponse, url: URL) => void | Promise<void>;

const ROUTES: Partial<Record<string, Route>> = {
  "GET /health": (ctx, _req, res) => {
    json(res, 200, { events: ctx.events.seq, devices: ctx.devices(), hub: ctx.events.hub });
  },
  "GET /events": (ctx, _req, res, url) => {
    const after = Math.max(0, Number(url.searchParams.get("after") ?? 0) || 0);
    const events = [...ctx.events.after(after, 1000)].flatMap((b) => b.events);
    json(res, 200, { events, seq: ctx.events.seq, hub: ctx.events.hub });
  },
  "POST /events": (ctx, req, res) => postEvents(ctx, req, res),
  "GET /preview": preview,
  "POST /preview": preview,
};

async function handle(ctx: HttpContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://hub");
  if (
    await handleIssuesHttp(
      { store: ctx.issues, deployments: ctx.deployments, ...(ctx.tailscale ? { tailscale: ctx.tailscale } : {}) },
      req,
      res,
      () => body(req),
    )
  )
    return;
  if (url.pathname.startsWith("/assets/")) {
    const name = url.pathname.slice("/assets/".length);
    if (!ASSET_NAME.test(name)) {
      json(res, 404, { error: "not found" });
      return;
    }
    return asset(ctx, req, res, name);
  }
  const route = ROUTES[`${req.method ?? "GET"} ${url.pathname}`];
  if (route) await route(ctx, req, res, url);
  else json(res, 404, { error: "not found" });
}

/** Errors become a 400 with the message, never an unhandled rejection. */
export function handler(ctx: HttpContext, say: (line: string) => void) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    handle(ctx, req, res).catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      say(`http error: ${message}`);
      if (!res.headersSent) json(res, 400, { error: message });
      else if (!res.writableEnded) res.end();
    });
  };
}
