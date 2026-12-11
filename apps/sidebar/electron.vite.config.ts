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
const canvasServer = process.env.CANVAS_SERVER_URL ?? "http://127.0.0.1:4511";
const readGit = (args: string[]): string => {
  try {
    return execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
};
const firstNonEmpty = (...values: (string | undefined)[]): string => {
  for (const v of values) {
    const trimmed = v?.trim();
    if (trimmed) return trimmed;
  }
  return "";
};
const buildCommit = firstNonEmpty(process.env.BUILD_COMMIT, readGit(["rev-parse", "HEAD"]));
const buildBranch = firstNonEmpty(
  process.env.BUILD_BRANCH,
  readGit(["symbolic-ref", "--short", "HEAD"]),
  readGit(["rev-parse", "--abbrev-ref", "HEAD"]),
);
const buildDirty =
  process.env.BUILD_DIRTY !== undefined
    ? process.env.BUILD_DIRTY.trim() === "1"
    : readGit(["status", "--porcelain"]).length > 0;
const buildDefine = {
  __BUILD_COMMIT__: JSON.stringify(buildCommit),
  __BUILD_BRANCH__: JSON.stringify(buildBranch),
  __BUILD_DIRTY__: JSON.stringify(buildDirty),
};

export default defineConfig({
  main: {
    define: buildDefine,
    resolve: { alias: { $shared: shared }, dedupe: ["effect"] },
    build: {
      externalizeDeps: { exclude: ["@context/agents", "@context/dev-review", "@context/hub", "@context/issues"] },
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
    define: buildDefine,
    resolve: {
      alias: {
        $lib: resolve(__dirname, "src/renderer/src/lib"),
        $shared: shared,
        $ghostty: resolve(repoRoot, "vendor/t3code/apps/web/src/terminal/ghostty"),
        "@t3tools/shared/keybindings": resolve(repoRoot, "vendor/t3code/packages/shared/src/keybindings.ts"),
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
