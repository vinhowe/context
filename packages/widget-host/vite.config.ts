// The "unique bundler": Vite rooted at the VAULT, not the repo. It discovers each app under
// `<vault>/apps/*/view.svelte`, wraps it in a generated mount entry, compiles it to a
// standalone ESM bundle, and serves it (dev = HMR into the overlay's sandboxed iframe; build =
// static bundles). App source lives in the vault and syncs; only the compiled output is served.
//
// Point NOTE_AGENT_VAULT at the real vault to bundle real apps; defaults to the bundled
// example vault so the toolchain is verifiable in isolation.

import { defineConfig, type Plugin } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { readdirSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const VAULT = process.env.NOTE_AGENT_VAULT ?? resolve(here, "example-vault");
const APPS_DIR = join(VAULT, "apps");

/** Every `apps/<name>/view.svelte` in the vault is one app. */
function discoverApps(): Record<string, string> {
  const apps: Record<string, string> = {};
  if (!existsSync(APPS_DIR)) return apps;
  for (const name of readdirSync(APPS_DIR)) {
    const view = join(APPS_DIR, name, "view.svelte");
    if (existsSync(view)) apps[name] = view;
  }
  return apps;
}

const apps = discoverApps();

if (Object.keys(apps).length === 0) {
  console.warn(`[widget-host] no apps found under ${APPS_DIR} — nothing to build.`);
  process.exit(0);
}

// A virtual entry per app: mount its view.svelte and open the host channel. Keeps app folders
// clean (just view.svelte + widget.yaml) — no boilerplate main.ts per app.
const PREFIX = "virtual:widget/";
function widgetEntries(): Plugin {
  return {
    name: "widget-entries",
    resolveId(id) {
      if (id.startsWith(PREFIX)) return "\0" + id;
    },
    load(id) {
      if (!id.startsWith("\0" + PREFIX)) return;
      const name = id.slice(("\0" + PREFIX).length);
      const view = apps[name];
      if (!view) return;
      return [
        `import { mount } from 'svelte';`,
        `import { connectHost } from '@note-agent/widget';`,
        `import View from ${JSON.stringify(view)};`,
        `connectHost();`,
        `mount(View, { target: document.body });`,
      ].join("\n");
    },
  };
}

export default defineConfig({
  plugins: [svelte(), widgetEntries()],
  resolve: {
    // The SDK is the widget's only sanctioned import; resolve it to source.
    alias: { "@note-agent/widget": resolve(here, "../widget-sdk/src/index.ts") },
  },
  build: {
    outDir: resolve(here, "dist/apps"),
    emptyOutDir: true,
    rollupOptions: {
      input: Object.fromEntries(Object.keys(apps).map((name) => [name, `${PREFIX}${name}`])),
      output: { entryFileNames: "[name]/view.js", chunkFileNames: "_chunks/[name]-[hash].js", format: "es" },
    },
  },
});
