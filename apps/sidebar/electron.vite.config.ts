import { resolve } from "node:path";
import { devReviewPlugin } from "@context/dev-review/vite";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";

const shared = resolve(__dirname, "src/shared");
const catalogPath = resolve(__dirname, "../../copy/catalog.toml");

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ["@context/agents", "@context/issues"] })],
    resolve: { alias: { $shared: shared }, dedupe: ["effect"] },
    build: { rollupOptions: { input: resolve(__dirname, "src/main/index.ts") } },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { $shared: shared } },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/preload/index.ts"),
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    resolve: {
      alias: { $lib: resolve(__dirname, "src/renderer/src/lib"), $shared: shared },
      dedupe: ["effect", "svelte"],
    },
    // Unminified, so stacks in the diagnostics log are readable.
    build: { minify: false, rollupOptions: { input: resolve(__dirname, "src/renderer/index.html") } },
    plugins: [tailwindcss(), devReviewPlugin({ catalogPath }), svelte()],
  },
});
