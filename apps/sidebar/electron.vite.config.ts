import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { devReviewPlugin } from "@context/dev-review/vite";
import { defineConfig } from "electron-vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import type { Plugin } from "vite";

const repoRoot = resolve(__dirname, "../..");
const shared = resolve(__dirname, "src/shared");
const catalogPath = resolve(repoRoot, "copy/catalog.toml");
const canvasWasmEntry = resolve(repoRoot, "crates/canvas-wasm/pkg/canvas_wasm.js");
const canvasServer = process.env.CANVAS_SERVER_URL ?? "https://canvas-dev.example.test";
const buildCommit = (() => {
  const fromEnv = process.env.BUILD_COMMIT?.trim();
  if (fromEnv) return fromEnv;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
})();

function copyFontsDir(srcDir: string, dstDir: string): void {
  if (!existsSync(srcDir)) return;
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    if (entry.endsWith(".ttf") || entry.endsWith(".txt")) {
      copyFileSync(resolve(srcDir, entry), resolve(dstDir, entry));
    }
  }
}

function serveFontDir(dir: string, req: IncomingMessage, res: ServerResponse): void {
  const pathOnly = (req.url ?? "/").split("?")[0] ?? "/";
  let name = "";
  try {
    name = decodeURIComponent(pathOnly).replace(/^\/+/, "");
  } catch {
    res.statusCode = 404;
    res.end("Not found");
    return;
  }
  if (!name.endsWith(".ttf") || ["/", "\\", "..", "\0"].some((bad) => name.includes(bad))) {
    res.statusCode = 404;
    res.end("Not found");
    return;
  }
  const filePath = resolve(dir, name);
  if (dirname(filePath) !== dir || !existsSync(filePath)) {
    res.statusCode = 404;
    res.end("Not found");
    return;
  }
  const bytes = readFileSync(filePath);
  res.statusCode = 200;
  res.setHeader("Content-Type", "font/ttf");
  res.setHeader("Content-Length", String(bytes.byteLength));
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.end(req.method === "HEAD" ? undefined : bytes);
}

/** Serve Canvas `.ttf` fonts in dev and copy them into the renderer build output (honoring `--outDir`). */
function sidebarCanvasFontsPlugin(): Plugin {
  const fontsDir = resolve(repoRoot, "assets/fonts");
  const fallbackFontsDir = resolve(repoRoot, "assets/fallback-fonts");
  let rendererOutDir = resolve(__dirname, "out/renderer");
  return {
    name: "sidebar-canvas-fonts",
    configResolved(config) {
      rendererOutDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use("/assets/fonts", (req, res) => serveFontDir(fontsDir, req, res));
      server.middlewares.use("/assets/fallback-fonts", (req, res) => serveFontDir(fallbackFontsDir, req, res));
    },
    closeBundle() {
      copyFontsDir(fontsDir, resolve(rendererOutDir, "assets/fonts"));
      copyFontsDir(fallbackFontsDir, resolve(rendererOutDir, "assets/fallback-fonts"));
    },
  };
}

export default defineConfig({
  main: {
    define: { __BUILD_COMMIT__: JSON.stringify(buildCommit) },
    resolve: { alias: { $shared: shared }, dedupe: ["effect"] },
    build: {
      externalizeDeps: { exclude: ["@context/agents", "@context/issues"] },
      rolldownOptions: { input: resolve(__dirname, "src/main/index.ts") },
    },
  },
  preload: {
    resolve: { alias: { $shared: shared } },
    build: {
      externalizeDeps: { exclude: ["electron-chrome-extensions"] },
      rolldownOptions: {
        input: {
          index: resolve(__dirname, "src/preload/index.ts"),
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    define: { __BUILD_COMMIT__: JSON.stringify(buildCommit) },
    resolve: {
      alias: {
        $lib: resolve(__dirname, "src/renderer/src/lib"),
        $shared: shared,
        "$canvas-wasm": canvasWasmEntry,
      },
      dedupe: ["effect", "svelte"],
    },
    server: {
      fs: { allow: [repoRoot] },
      proxy: {
        "/canvas-proxy": {
          target: canvasServer,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/canvas-proxy/, ""),
        },
      },
    },
    // Unminified, so stacks in the diagnostics log are readable.
    build: { minify: false, rolldownOptions: { input: resolve(__dirname, "src/renderer/index.html") } },
    plugins: [tailwindcss(), devReviewPlugin({ catalogPath }), svelte(), sidebarCanvasFontsPlugin()],
  },
});
