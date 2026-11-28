import { readFile, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { currentGitBranch, currentGitCommit, IssueStore, resolveIssuesDir } from "@context/issues";
import { parseCatalogToml, serializeCatalogToml } from "./toml.js";
import {
  appendCopyToStore,
  appendPinToStore,
  copyDecisionsToCatalog,
  dismissPinInStore,
  issueToPin,
  type CreatePinBody,
} from "./vite-issues.ts";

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
  /** Optional override for the shared `@context/issues` store directory (default: `<git-common-dir>/issues`). */
  issuesDir?: string;
  /** Legacy alias kept for existing configs; ignored when `issuesDir` is set. */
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
  app?: string;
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

async function handleReviewRequest(
  meta: { catalogPath: string; store: IssueStore; branch?: string | undefined },
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== "POST") {
    sendJson(res, 405, { ok: false, error: "method not allowed" });
    return;
  }
  try {
    const payload = JSON.parse(await readBody(req)) as ReviewPayload;
    const catalog = parseCatalogToml(await readFile(meta.catalogPath, "utf8"));
    const entry = catalog[payload.id];
    if (!entry) {
      sendJson(res, 404, { ok: false, error: "unknown copy id" });
      return;
    }
    entry.status = payload.status;
    if (payload.template !== undefined) entry.template = payload.template;
    if (payload.variants !== undefined) entry.variants = payload.variants;
    await writeFile(meta.catalogPath, serializeCatalogToml(catalog), "utf8");
    appendCopyToStore(meta.store, { ...payload, ...(meta.branch ? { branch: meta.branch } : {}) });
    sendJson(res, 200, { ok: true, entry });
  } catch (err: unknown) {
    sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

async function handleFeedbackRequest(
  meta: { store: IssueStore; branch?: string | undefined; commit?: string | undefined },
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    if (req.method === "GET") {
      const pins = [...meta.store.project().values()].map(issueToPin);
      const copy = copyDecisionsToCatalog(meta.store.projectCopy());
      sendJson(res, 200, {
        ok: true,
        pins,
        copy,
        feedbackPath: meta.store.opsPath,
        branch: meta.branch,
        commit: meta.commit,
      });
      return;
    }
    if (req.method === "POST") {
      const body = JSON.parse(await readBody(req)) as CreatePinBody;
      sendJson(res, 200, {
        ok: true,
        pin: appendPinToStore(meta.store, body, { branch: meta.branch, commit: meta.commit }),
      });
      return;
    }
    if (req.method === "DELETE") {
      const id = new URL(req.url ?? "/", "http://dev").searchParams.get("id");
      if (!id) {
        sendJson(res, 400, { ok: false, error: "missing id" });
        return;
      }
      dismissPinInStore(meta.store, id);
      sendJson(res, 200, { ok: true });
      return;
    }
    sendJson(res, 405, { ok: false, error: "method not allowed" });
  } catch (err: unknown) {
    sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Vite dev plugin powering `@context/dev-review` backed by the shared `@context/issues` store. */
export function devReviewPlugin(options: DevReviewPluginOptions = {}): DevReviewVitePlugin {
  const storeDir = options.issuesDir ? resolve(options.issuesDir) : resolveIssuesDir();
  const store = new IssueStore(storeDir);
  const branch = currentGitBranch();
  const commit = currentGitCommit();
  const catalogPath = options.catalogPath ? resolve(options.catalogPath) : null;
  const virtualId = options.virtualCatalogId ?? "virtual:copy-catalog";
  const resolvedVirtualId = `\0${virtualId}`;

  return {
    name: "context-dev-review",
    resolveId(id) {
      return catalogPath && id === virtualId ? resolvedVirtualId : undefined;
    },
    async load(id) {
      if (!catalogPath || id !== resolvedVirtualId) return undefined;
      this.addWatchFile(catalogPath);
      const catalog = parseCatalogToml(await readFile(catalogPath, "utf8"));
      return `export const initialCatalog = ${JSON.stringify(catalog)};`;
    },
    configureServer(server) {
      const meta = { store, branch, commit };
      server.middlewares.use("/__dev/feedback", (req, res) => {
        void handleFeedbackRequest(meta, req, res);
      });
      if (catalogPath) {
        const reviewMeta = { catalogPath, store, branch };
        server.middlewares.use("/__copy/review", (req, res) => {
          void handleReviewRequest(reviewMeta, req, res);
        });
      }
    },
  };
}
