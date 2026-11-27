import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { parseCatalogToml, serializeCatalogToml } from "./toml.js";

/** Version-agnostic Vite plugin shape compatible across Vite 5, 6, and 8 workspaces. */
interface DevReviewVitePlugin {
  name: string;
  resolveId(id: string): string | undefined;
  load(this: { addWatchFile(id: string): void }, id: string): Promise<string | undefined>;
  configureServer(server: {
    middlewares: { use(route: string, fn: (req: IncomingMessage, res: ServerResponse) => void): void };
  }): void;
}

interface DevReviewPluginOptions {
  /** Path where agent feedback pins are persisted (default: `<git-common-repo>/.local/ui-feedback.json`). */
  feedbackPath?: string;
  /** Optional `copy/catalog.toml` path to enable live Copy Provenance editing. */
  catalogPath?: string;
  /** Virtual module ID for the parsed copy catalog (default: `virtual:copy-catalog`). */
  virtualCatalogId?: string;
}

interface ReviewPayload {
  id: string;
  status: "draft" | "approved";
  template?: string;
  variants?: Record<string, string>;
}

function gitText(args: string[]): string | undefined {
  try {
    const out = execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out || undefined;
  } catch {
    return undefined;
  }
}

/** Resolve one shared `.local/ui-feedback.json` across all worktrees of the same git repo (beads pattern). */
function resolveSharedFeedbackPath(): string {
  const commonDir = gitText(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return commonDir ? resolve(dirname(commonDir), ".local/ui-feedback.json") : resolve(".local/ui-feedback.json");
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk instanceof Uint8Array ? Buffer.from(chunk) : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

async function handleReviewRequest(catalogPath: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    sendJson(res, 405, { ok: false, error: "method not allowed" });
    return;
  }
  try {
    const payload = JSON.parse(await readBody(req)) as ReviewPayload;
    const catalog = parseCatalogToml(await readFile(catalogPath, "utf8"));
    const entry = catalog[payload.id];
    if (!entry) {
      sendJson(res, 404, { ok: false, error: "unknown copy id" });
      return;
    }
    entry.status = payload.status;
    if (payload.template !== undefined) entry.template = payload.template;
    if (payload.variants !== undefined) entry.variants = payload.variants;
    await writeFile(catalogPath, serializeCatalogToml(catalog), "utf8");
    sendJson(res, 200, { ok: true, entry });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    sendJson(res, 400, { ok: false, error: msg });
  }
}

async function readFeedbackFile(feedbackPath: string): Promise<unknown[]> {
  try {
    const raw = await readFile(feedbackPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? Array.from<unknown>(parsed) : [];
  } catch {
    return [];
  }
}

interface FeedbackRouteMeta {
  feedbackPath: string;
  branch?: string | undefined;
}

async function handleFeedbackRequest(
  meta: FeedbackRouteMeta,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    if (req.method === "GET") {
      const pins = await readFeedbackFile(meta.feedbackPath);
      sendJson(res, 200, { ok: true, pins, feedbackPath: meta.feedbackPath, branch: meta.branch });
      return;
    }
    if (req.method === "PUT") {
      const body = JSON.parse(await readBody(req)) as { pins?: unknown[] };
      const pins = Array.isArray(body.pins) ? body.pins : [];
      await mkdir(dirname(meta.feedbackPath), { recursive: true });
      await writeFile(meta.feedbackPath, `${JSON.stringify(pins, null, 2)}\n`, "utf8");
      sendJson(res, 200, { ok: true, pins });
      return;
    }
    sendJson(res, 405, { ok: false, error: "method not allowed" });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    sendJson(res, 400, { ok: false, error: msg });
  }
}

/** Vite dev plugin powering `@context/dev-review` feedback pin storage and optional TOML copy review. */
export function devReviewPlugin(options: DevReviewPluginOptions = {}): DevReviewVitePlugin {
  const feedbackPath = options.feedbackPath ? resolve(options.feedbackPath) : resolveSharedFeedbackPath();
  const branch = gitText(["branch", "--show-current"]);
  const catalogPath = options.catalogPath ? resolve(options.catalogPath) : null;
  const virtualId = options.virtualCatalogId ?? "virtual:copy-catalog";
  const resolvedVirtualId = `\0${virtualId}`;

  return {
    name: "context-dev-review",
    resolveId(id) {
      if (catalogPath && id === virtualId) return resolvedVirtualId;
      return undefined;
    },
    async load(id) {
      if (!catalogPath || id !== resolvedVirtualId) return undefined;
      this.addWatchFile(catalogPath);
      const raw = await readFile(catalogPath, "utf8");
      const catalog = parseCatalogToml(raw);
      return `export const initialCatalog = ${JSON.stringify(catalog)};`;
    },
    configureServer(server) {
      server.middlewares.use("/__dev/feedback", (req, res) => {
        void handleFeedbackRequest({ feedbackPath, branch }, req, res);
      });
      if (catalogPath) {
        server.middlewares.use("/__copy/review", (req, res) => {
          void handleReviewRequest(catalogPath, req, res);
        });
      }
    },
  };
}
