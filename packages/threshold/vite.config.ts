// Builds the extension into dist/, which IS the unpacked extension you load in Arc:
// - the two UI pages (gate overlay iframe + post-ping popup) as ordinary Vite/Svelte apps;
// - the MV3 service worker and content script (src/background.ts, src/content.ts) as plain
//   scripts at fixed names, since manifest.json (in public/, copied as is) refers to them.
// Neither script imports anything at runtime, so each builds to one self-contained file.

import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

const here = (p: string) => resolve(import.meta.dirname, p);
const SCRIPTS = new Set(["background", "content"]);

export default defineConfig({
  plugins: [svelte(), tailwindcss()],
  build: {
    outDir: "dist",
    rollupOptions: {
      input: {
        gate: here("gate.html"),
        postping: here("postping.html"),
        background: here("src/background.ts"),
        content: here("src/content.ts"),
      },
      output: {
        entryFileNames: (chunk) => (SCRIPTS.has(chunk.name) ? "[name].js" : "assets/[name]-[hash].js"),
      },
    },
  },
});
