// Builds the extension into dist/, which IS the unpacked extension you load in Chrome: the MV3
// service worker and content script (src/background.ts, src/content.ts) as plain scripts at fixed
// names, since manifest.json (in public/, copied as is) refers to them. They share no code, so each
// builds to one self-contained file. build.txt says when it was built (background.ts reloads on it).
import { defineConfig, type Plugin } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

const here = (p: string) => resolve(import.meta.dirname, p);

/** build.txt: when it was built, which the service worker watches to reload itself on a redeploy. */
const stamp: Plugin = {
  name: "build-stamp",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "build.txt", source: String(Date.now()) });
  },
};

/** The content scripts each in a function of its own: put into a page again (fresh.ts), it mustn't
 *  declare its names twice in the page's extension world. */
const ownScope: Plugin = {
  name: "own-scope",
  renderChunk(code, chunk) {
    return chunk.name === "content" || chunk.name === "watch" ? `(() => {\n${code}\n})();\n` : null;
  },
};

export default defineConfig({
  plugins: [svelte(), tailwindcss(), stamp, ownScope],
  resolve: {
    alias: {
      $shared: here("../../apps/sidebar/src/shared"),
      $lib: here("../../apps/sidebar/src/renderer/src/lib"),
    },
  },
  build: {
    outDir: "dist",
    rollupOptions: {
      input: {
        background: here("src/background.ts"),
        content: here("src/content.ts"),
        watch: here("src/watch.ts"),
        panel: here("panel.html"),
        pane: here("pane.html"),
      },
      output: {
        entryFileNames: (c) => (c.name === "panel" || c.name === "pane" ? "assets/[name]-[hash].js" : "[name].js"),
      },
    },
  },
});
