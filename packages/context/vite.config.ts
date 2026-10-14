// Builds the extension into dist/, which IS the unpacked extension you load in Chrome: the MV3
// service worker and content script (src/background.ts, src/content.ts) as plain scripts at fixed
// names, since manifest.json (in public/, copied as is) refers to them. They share no code, so each
// builds to one self-contained file.
import { defineConfig } from "vite";
import { resolve } from "node:path";

const here = (p: string) => resolve(import.meta.dirname, p);

export default defineConfig({
  build: {
    outDir: "dist",
    rollupOptions: {
      input: { background: here("src/background.ts"), content: here("src/content.ts") },
      output: { entryFileNames: "[name].js" },
    },
  },
});
