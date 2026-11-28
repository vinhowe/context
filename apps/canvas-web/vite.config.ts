import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { devReviewPlugin } from "@context/dev-review/vite";
import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "../..");
const CANVAS_SERVER = process.env.CANVAS_SERVER_URL ?? "http://127.0.0.1:4511";

export default defineConfig({
  plugins: [
    tailwindcss(),
    devReviewPlugin({
      catalogPath: resolve(REPO_ROOT, "copy/catalog.toml"),
    }),
    sveltekit({
      preprocess: vitePreprocess(),
      adapter: adapter({ fallback: "index.html" }),
    }),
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
    },
  },
});
