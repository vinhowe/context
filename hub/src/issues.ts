// Isolated HTTP doorway for the repo-backed issue store (`@context/issues`):
//   GET  /issues/ops?after=N         { ops, cursor }
//   POST /issues/ops  { ops }        append idempotent ops; { accepted, cursor }
//   GET  /issues/state               materialized { issues, cursor }
//   PUT|GET|HEAD /issues/assets/<sha>.<ext>   isolated attachment blobs
// Completely separate from hub.db (personal notes) and personal AssetStore.
import { createReadStream, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ISSUE_ASSET_NAME, type IssueStore } from "@context/issues";

const ASSET_TYPES: Partial<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

function sendJson(res: ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function serveIssueAsset(store: IssueStore, name: string, method: string, res: ServerResponse): void {
  if (!store.assets.has(name)) {
    sendJson(res, 404, { error: "no such asset" });
    return;
  }
  const path = store.assets.path(name);
  const ext = name.slice(name.lastIndexOf(".") + 1);
  res.writeHead(200, {
    "content-type": ASSET_TYPES[ext] ?? "application/octet-stream",
    "content-length": statSync(path).size,
  });
  if (method === "HEAD") return void res.end();
  createReadStream(path).pipe(res);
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
    serveIssueAsset(store, name, req.method, res);
    return;
  }
  sendJson(res, 405, { error: "method" });
}

async function postOps(store: IssueStore, res: ServerResponse, readBody: () => Promise<Buffer>): Promise<void> {
  const parsed: unknown = JSON.parse((await readBody()).toString("utf8"));
  const ops = typeof parsed === "object" && parsed !== null && "ops" in parsed ? parsed.ops : undefined;
  if (!Array.isArray(ops)) {
    sendJson(res, 400, { error: "expected { ops: [...] }" });
    return;
  }
  const { accepted, cursor } = store.append(ops);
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

/** Handle `/issues/*` requests; returns true if handled, false otherwise. */
export async function handleIssuesHttp(
  store: IssueStore,
  req: IncomingMessage,
  res: ServerResponse,
  readBody: () => Promise<Buffer>,
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://hub");
  if (!url.pathname.startsWith("/issues/")) return false;
  if (url.pathname.startsWith("/issues/assets/")) {
    await handleIssueAsset(store, req, res, readBody);
    return true;
  }
  const key = `${req.method ?? "GET"} ${url.pathname}`;
  if (key === "GET /issues/ops") getOps(store, url, res);
  else if (key === "POST /issues/ops") await postOps(store, res, readBody);
  else if (key === "GET /issues/state") getState(store, res);
  else sendJson(res, 404, { error: "not found" });
  return true;
}
