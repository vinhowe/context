// The "unique bundler": Vite rooted at the VAULT, not the repo. It discovers each app under
// `<vault>/apps/*/view.svelte`, wraps it in a generated mount entry, compiles it to a
// self-contained page (JS with inline CSS + an index.html), and serves it — dev = HMR into the
// overlay's sandboxed iframe; build+preview = static pages the iframe loads over localhost.
//
// The Vite/Svelte config lives HERE (repo, trusted) and only pulls .svelte *source* from the
// vault, so the compiler never auto-loads a vault-side config file. Point NOTE_AGENT_VAULT at
// the real vault to bundle real apps; defaults to the bundled example vault.

import { defineConfig, type Plugin } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { readdirSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const VAULT = process.env.NOTE_AGENT_VAULT ?? resolve(here, "example-vault");
const APPS_DIR = join(VAULT, "apps");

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
// clean (just view.svelte + widget.yaml).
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
      const base = resolve(here, "base.css");
      return [
        `import { mount } from 'svelte';`,
        `import { connectHost } from '@note-agent/widget';`,
        // Inline the compiled Tailwind + dark base into the bundle (self-contained; no link tag).
        `import css from ${JSON.stringify(base + "?inline")};`,
        `import View from ${JSON.stringify(view)};`,
        `const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);`,
        `connectHost();`,
        `mount(View, { target: document.body });`,
      ].join("\n");
    },
  };
}

// Emit a loadable index.html per app + a dev-host harness that embeds one app in a sandboxed
// iframe and speaks the host RPC — the reference the overlay's WidgetHost mirrors.
function emitPages(): Plugin {
  const names = Object.keys(apps);
  return {
    name: "widget-pages",
    generateBundle() {
      for (const name of names) {
        this.emitFile({
          type: "asset",
          fileName: `apps/${name}/index.html`,
          source: `<!doctype html><html><head><meta charset="utf8"><title>${name}</title></head><body><script type="module" src="./view.js"></script></body></html>\n`,
        });
      }
      // The dev host embeds the first app (there always is one: the config exits early without).
      if (names[0] !== undefined)
        this.emitFile({ type: "asset", fileName: "dev-host.html", source: devHost(names[0]) });
    },
  };
}

function devHost(app: string): string {
  return `<!doctype html><html><head><meta charset="utf8"><title>widget dev host</title>
<style>body{font:14px system-ui;margin:2rem;background:#1c1c1e;color:#e5e7eb}iframe{width:420px;height:220px;border:1px solid rgba(255,255,255,.1);border-radius:8px;background:transparent}</style>
</head><body>
<p>dev host — embeds <code>${app}</code> in a sandboxed iframe and speaks the RPC.</p>
<iframe id="f" sandbox="allow-scripts" src="apps/${app}/index.html"></iframe>
<script>
  let rows = [{ id: 1, label: "alpha" }, { id: 2, label: "beta" }];
  const f = document.getElementById("f");
  function push() { f.contentWindow.postMessage({ type: "rows", rows }, "*"); }
  addEventListener("message", (e) => {
    if (e.source !== f.contentWindow) return;          // only our widget frame
    const m = e.data || {};
    if (m.type === "ready") push();
    else if (m.type === "put_row") { rows = rows.map((r) => r.id === m.row.id ? m.row : r); push(); }
  });
</script>
</body></html>\n`;
}

export default defineConfig({
  plugins: [svelte({ emitCss: false }), tailwindcss(), widgetEntries(), emitPages()],
  resolve: {
    alias: { "@note-agent/widget": resolve(here, "../widget-sdk/src/index.ts") },
  },
  // A sandboxed iframe has an opaque origin, and `type=module` scripts are CORS-gated, so the
  // widget server must allow cross-origin script loads. (Widgets are read-only static bundles.)
  preview: { port: 4477, strictPort: true, headers: { "Access-Control-Allow-Origin": "*" } },
  server: { headers: { "Access-Control-Allow-Origin": "*" } },
  build: {
    outDir: resolve(here, "dist"),
    emptyOutDir: true,
    rollupOptions: {
      input: Object.fromEntries(Object.keys(apps).map((name) => [name, `${PREFIX}${name}`])),
      output: { entryFileNames: "apps/[name]/view.js", chunkFileNames: "apps/_chunks/[name]-[hash].js", format: "es" },
    },
  },
});
