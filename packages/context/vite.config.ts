// Builds the extension into dist/, which IS the unpacked extension you load in Chrome: the MV3
// service worker and content scripts (src/background.ts, src/content.ts, src/watch.ts) as scripts
// at fixed names, since manifest.json (in public/, copied as is) refers to them. A content script
// can't import (it isn't a module), so each is built on its own (CONTEXT_SCRIPT names it: `pnpm
// build` runs all three), carrying its own copy of whatever it shares with the pages; the rest are
// built together. build.txt says when it was built (background.ts reloads on it).
import { devReviewPlugin } from "@context/dev-review/vite";
import { defineConfig, type Plugin } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const here = (p: string) => resolve(import.meta.dirname, p);

/** build.txt: when it was built, which the service worker watches to reload itself on a redeploy. */
const stamp: Plugin = {
  name: "build-stamp",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "build.txt", source: String(Date.now()) });
  },
};

/** A file's bytes as base64 text, for `import x from "file?base64"` (the cards' fonts: the content
 *  script has to carry them, as it can't fetch the extension's files from a page). */
const base64: Plugin = {
  name: "base64",
  enforce: "pre",
  async load(id) {
    if (!id.endsWith("?base64")) return null;
    const bytes = await readFile(id.slice(0, -"?base64".length));
    return `export default ${JSON.stringify(bytes.toString("base64"))};`;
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

/** The content script this build is of, if it's one. */
const script = process.env.CONTEXT_SCRIPT;

const pages = {
  outDir: "dist",
  rolldownOptions: {
    input: {
      background: here("src/background.ts"),
      panel: here("panel.html"),
      pane: here("pane.html"),
      settings: here("settings.html"),
    },
    output: {
      entryFileNames: (c: { name: string }) => (c.name === "background" ? "[name].js" : "assets/[name]-[hash].js"),
    },
  },
};

const contentScript = (name: string) => ({
  outDir: "dist",
  emptyOutDir: false,
  rolldownOptions: { input: { [name]: here(`src/${name}.ts`) }, output: { entryFileNames: "[name].js" } },
});

export default defineConfig({
  plugins: [
    base64,
    devReviewPlugin({ catalogPath: here("../../copy/catalog.toml") }),
    svelte(),
    tailwindcss(),
    stamp,
    ownScope,
  ],
  resolve: {
    alias: {
      $shared: here("../../apps/sidebar/src/shared"),
      $lib: here("../../apps/sidebar/src/renderer/src/lib"),
    },
  },
  build: script ? contentScript(script) : pages,
});
