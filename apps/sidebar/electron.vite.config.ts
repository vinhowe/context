import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { devReviewPlugin } from "@context/dev-review/vite";
import { canvasFontsPlugin } from "@context/ui-theme/vite";
import { defineConfig } from "electron-vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";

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
    plugins: [
      tailwindcss(),
      devReviewPlugin({ catalogPath }),
      svelte(),
      canvasFontsPlugin({
        name: "sidebar-canvas-fonts",
        fontsDir: resolve(repoRoot, "assets/fonts"),
        fallbackFontsDir: resolve(repoRoot, "assets/fallback-fonts"),
      }),
    ],
  },
});
