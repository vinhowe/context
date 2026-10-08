import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";

const shared = resolve(__dirname, "src/shared");

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { $shared: shared } },
    build: { rollupOptions: { input: resolve(__dirname, "src/main/index.ts") } },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { $shared: shared } },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/preload/index.ts"),
          box: resolve(__dirname, "src/preload/box.ts"),
          border: resolve(__dirname, "src/preload/border.ts"),
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    resolve: { alias: { $lib: resolve(__dirname, "src/renderer/src/lib"), $shared: shared } },
    // Unminified, so stacks in the diagnostics log are readable.
    build: { minify: false, rollupOptions: { input: resolve(__dirname, "src/renderer/index.html") } },
    plugins: [svelte(), tailwindcss()],
  },
});
