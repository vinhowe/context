// Serves the compiled widget bundles (packages/widget-host/dist) over localhost so the
// overlay's sandboxed iframes can load them. A sandboxed iframe has an opaque origin and
// `type=module` scripts are CORS-gated, so every response carries Access-Control-Allow-Origin.
// Bundles are static, read-only; the host (WidgetHost.svelte) mediates all data + effects.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { join, normalize, extname, sep } from "node:path";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".svg": "image/svg+xml",
};

async function serveFile(root: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    // Node always gives a request a non-empty url ("/" at least).
    let p = decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/");
    if (p.endsWith("/")) p += "index.html";
    const abs = normalize(join(root, p));
    // Contain to the dist dir (no path traversal).
    if (abs !== root && !abs.startsWith(root + sep)) {
      res.writeHead(403).end();
      return;
    }
    const data = await readFile(abs);
    res.writeHead(200, {
      "Content-Type": MIME[extname(abs)] ?? "application/octet-stream",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    });
    res.end(data);
  } catch {
    res.writeHead(404).end("not found");
  }
}

export function startWidgetServer(distDir: string, port: number): Server {
  const root = normalize(distDir);
  const server = createServer((req, res) => void serveFile(root, req, res));
  // Never let a port conflict (e.g. a lingering instance) crash the overlay — degrade the
  // widget feature instead. Unhandled 'error' on an http.Server would take down main.
  server.on("error", (e: NodeJS.ErrnoException) => {
    console.warn(`[overlay] widget server not started (${e.code ?? String(e)}); widgets unavailable this session`);
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`[overlay] widget server serving ${root} on http://127.0.0.1:${port}`);
  });
  return server;
}
