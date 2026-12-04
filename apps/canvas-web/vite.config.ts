import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { devReviewPlugin } from "@context/dev-review/vite";
import { canvasFontsPlugin } from "@context/ui-theme/vite";
import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "../..");
const readGit = (args: string[]): string => {
  try {
    return execFileSync("git", args, {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
};
const primaryRoot = (() => {
  const common = readGit(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return common ? dirname(common) : REPO_ROOT;
})();
const repoEnv = { ...loadEnv("", primaryRoot, ""), ...loadEnv("", REPO_ROOT, "") };
const allowedHosts = [
  ...new Set([
    ".ts.net",
    ...(process.env.CANVAS_ALLOWED_HOSTS ?? repoEnv.CANVAS_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean),
  ]),
];
const CANVAS_SERVER = process.env.CANVAS_SERVER_URL ?? "http://127.0.0.1:4511";
const ISSUES_HUB = process.env.CONTEXT_HUB_URL ?? process.env.NOTE_HUB_URL ?? "http://127.0.0.1:9330";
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

export default defineConfig({
  define: {
    __BUILD_COMMIT__: JSON.stringify(buildCommit),
    __BUILD_BRANCH__: JSON.stringify(buildBranch),
    __BUILD_DIRTY__: JSON.stringify(buildDirty),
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
    canvasFontsPlugin({
      fontsDir: resolve(REPO_ROOT, "assets/fonts"),
      fallbackFontsDir: resolve(REPO_ROOT, "assets/fallback-fonts"),
      buildDir: resolve(here, "build"),
    }),
  ],
  resolve: {
    alias: {
      "$canvas-wasm": resolve(REPO_ROOT, "crates/canvas-wasm/pkg/canvas_wasm.js"),
    },
  },
  server: {
    allowedHosts,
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
