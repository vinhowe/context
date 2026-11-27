import { resolve } from "node:path";
import { defineConfig } from "electron-vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  main: {
    // Keep node deps (ws + its native bufferutil) external — bundling ws breaks
    // its frame masking (bufferUtil.mask is not a function).
    build: {
      externalizeDeps: true,
      rolldownOptions: { input: resolve(__dirname, "src/main/index.ts") },
    },
  },
  preload: {
    build: {
      externalizeDeps: true,
      rolldownOptions: { input: resolve(__dirname, "src/preload/index.ts") },
    },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    resolve: {
      alias: { $lib: resolve(__dirname, "src/renderer/src/lib") },
    },
    build: {
      rolldownOptions: { input: resolve(__dirname, "src/renderer/index.html") },
    },
    plugins: [svelte(), tailwindcss()],
  },
});
