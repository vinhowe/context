import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { devReviewPlugin } from "@context/dev-review/vite";
import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "../..");
const CANVAS_SERVER = process.env.CANVAS_SERVER_URL ?? "http://127.0.0.1:4511";
const ISSUES_HUB = process.env.CONTEXT_HUB_URL ?? process.env.NOTE_HUB_URL ?? "http://127.0.0.1:9330";
const buildCommit = (() => {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
})();

function sendNotFound(res: ServerResponse): void {
  res.statusCode = 404;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.end("Not found");
}

function isSafeFontFilename(name: string): boolean {
  if (!name.endsWith(".ttf")) return false;
  return !["/", "\\", "..", "\0"].some((bad) => name.includes(bad));
}

function parseFontName(rawUrl: string | undefined, allowed: ReadonlySet<string>): string | null {
  const pathOnly = (rawUrl ?? "/").split("?")[0] ?? "/";
  try {
    const decoded = decodeURIComponent(pathOnly);
    const name = decoded.startsWith("/") ? decoded.slice(1) : decoded;
    return isSafeFontFilename(name) && allowed.has(name) ? name : null;
  } catch {
    return null;
  }
}

function serveFontRequest(
  fontsDir: string,
  allowed: ReadonlySet<string>,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendNotFound(res);
    return;
  }
  const name = parseFontName(req.url, allowed);
  if (!name) {
    sendNotFound(res);
    return;
  }
  const filePath = resolve(fontsDir, name);
  if (dirname(filePath) !== fontsDir) {
    sendNotFound(res);
    return;
  }
  try {
    const bytes = readFileSync(filePath);
    res.statusCode = 200;
    res.setHeader("Content-Type", "font/ttf");
    res.setHeader("Content-Length", String(bytes.byteLength));
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(req.method === "HEAD" ? undefined : bytes);
  } catch {
    sendNotFound(res);
  }
}

function copyFontsToBuild(fontsDir: string, buildFontsDir: string): void {
  if (!existsSync(fontsDir)) return;
  mkdirSync(buildFontsDir, { recursive: true });
  for (const entry of readdirSync(fontsDir)) {
    if (entry.endsWith(".ttf") || entry.endsWith(".txt")) {
      copyFileSync(resolve(fontsDir, entry), resolve(buildFontsDir, entry));
    }
  }
}

function listAllowedTtfs(dir: string): Set<string> {
  return new Set(existsSync(dir) ? readdirSync(dir).filter((entry) => entry.endsWith(".ttf")) : []);
}

function canvasFontsPlugin(fontsDir: string, fallbackFontsDir: string, buildDir: string): Plugin {
  const allowed = listAllowedTtfs(fontsDir);
  const fallbackAllowed = listAllowedTtfs(fallbackFontsDir);
  const buildFontsDir = resolve(buildDir, "assets/fonts");
  const buildFallbackFontsDir = resolve(buildDir, "assets/fallback-fonts");
  const middleware = (req: IncomingMessage, res: ServerResponse): void => {
    serveFontRequest(fontsDir, allowed, req, res);
  };
  const fallbackMiddleware = (req: IncomingMessage, res: ServerResponse): void => {
    serveFontRequest(fallbackFontsDir, fallbackAllowed, req, res);
  };
  return {
    name: "canvas-fonts",
    configureServer(server) {
      server.middlewares.use("/assets/fonts", middleware);
      server.middlewares.use("/assets/fallback-fonts", fallbackMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use("/assets/fonts", middleware);
      server.middlewares.use("/assets/fallback-fonts", fallbackMiddleware);
    },
    buildApp: {
      order: "post",
      handler() {
        copyFontsToBuild(fontsDir, buildFontsDir);
        copyFontsToBuild(fallbackFontsDir, buildFallbackFontsDir);
        return Promise.resolve();
      },
    },
    closeBundle() {
      if (existsSync(buildDir)) {
        copyFontsToBuild(fontsDir, buildFontsDir);
        copyFontsToBuild(fallbackFontsDir, buildFallbackFontsDir);
      }
    },
  };
}

export default defineConfig({
  define: {
    __BUILD_COMMIT__: JSON.stringify(buildCommit),
  },
  plugins: [
    tailwindcss(),
    devReviewPlugin({
      catalogPath: resolve(REPO_ROOT, "copy/catalog.toml"),
    }),
    sveltekit({
      preprocess: vitePreprocess(),
      adapter: adapter({ fallback: "index.html" }),
    }),
    canvasFontsPlugin(
      resolve(REPO_ROOT, "assets/fonts"),
      resolve(REPO_ROOT, "assets/fallback-fonts"),
      resolve(here, "build"),
    ),
  ],
  resolve: {
    alias: {
      "$canvas-wasm": resolve(REPO_ROOT, "crates/canvas-wasm/pkg/canvas_wasm.js"),
    },
  },
  server: {
    allowedHosts: [".ts.net", ".example.test"],
    fs: {
      allow: [REPO_ROOT],
    },
    proxy: {
      "/ws": { target: CANVAS_SERVER, ws: true },
      "/api": { target: CANVAS_SERVER },
      "/mcp": { target: CANVAS_SERVER },
      "/health": { target: CANVAS_SERVER },
      "/issues": { target: ISSUES_HUB, changeOrigin: true },
    },
  },
});
