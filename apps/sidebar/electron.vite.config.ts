import { resolve } from "node:path";
import { defineConfig } from "electron-vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";

const shared = resolve(__dirname, "src/shared");

export default defineConfig({
  main: {
    resolve: { alias: { $shared: shared } },
    build: { externalizeDeps: true, rolldownOptions: { input: resolve(__dirname, "src/main/index.ts") } },
  },
  preload: {
    resolve: { alias: { $shared: shared } },
    build: {
      externalizeDeps: true,
      rolldownOptions: {
        input: {
          index: resolve(__dirname, "src/preload/index.ts"),
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    resolve: { alias: { $lib: resolve(__dirname, "src/renderer/src/lib"), $shared: shared } },
    // Unminified, so stacks in the diagnostics log are readable.
    build: { minify: false, rolldownOptions: { input: resolve(__dirname, "src/renderer/index.html") } },
    plugins: [svelte(), tailwindcss()],
  },
});
