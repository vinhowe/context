// Builds the two extension UI pages (gate overlay iframe + post-ping popup) as ordinary
// Vite/Svelte apps. The MV3 plumbing (manifest, content script, service worker) is plain
// static JS in public/ — no bundling, copied through to dist, which IS the unpacked
// extension you load in Arc.

import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

export default defineConfig({
  plugins: [svelte(), tailwindcss()],
  build: {
    outDir: "dist",
    rollupOptions: {
      input: {
        gate: resolve(import.meta.dirname, "gate.html"),
        postping: resolve(import.meta.dirname, "postping.html"),
      },
    },
  },
});
