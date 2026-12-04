// Builds the extension into dist/, which IS the unpacked extension you load in Chrome: the MV3
// service worker and content script (src/background.ts, src/content.ts) at fixed names referenced
// by the emitted dist/manifest.json. Local personal overrides (hub URL, extra sites) are read from
// gitignored `local.config.json` (with worktree fallback to the primary repo root).
import { devReviewPlugin } from "@context/dev-review/vite";
import { defineConfig, type Plugin } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const here = (p: string) => resolve(import.meta.dirname, p);

interface ExtraSite {
  app: string;
  hosts: string[];
  match?: string | undefined;
}

interface LocalConfig {
  hubHttpUrl: string;
  hubWsUrl: string;
  extraSites: ExtraSite[];
}

const DEFAULT_LOCAL_CONFIG: LocalConfig = {
  hubHttpUrl: "http://127.0.0.1:9330",
  hubWsUrl: "ws://127.0.0.1:9330/sync",
  extraSites: [],
};

function findLocalConfigPath(): string | null {
  const localPath = here("local.config.json");
  if (existsSync(localPath)) return localPath;
  try {
    const commonDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: import.meta.dirname,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const sharedPath = resolve(dirname(commonDir), "packages/context/local.config.json");
    if (existsSync(sharedPath)) return sharedPath;
  } catch {
    // Outside git repo or git unavailable: use defaults.
  }
  return null;
}

function parseExtraSite(raw: unknown): ExtraSite | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.app !== "string" || !Array.isArray(r.hosts)) return null;
  const hosts = r.hosts.filter((h): h is string => typeof h === "string" && h.trim().length > 0);
  if (hosts.length === 0) return null;
  return { app: r.app, hosts, match: typeof r.match === "string" ? r.match : undefined };
}

function loadLocalConfig(): LocalConfig {
  const path = findLocalConfigPath();
  if (!path) return DEFAULT_LOCAL_CONFIG;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const extraSites = Array.isArray(raw.extraSites)
      ? raw.extraSites.map(parseExtraSite).filter((s): s is ExtraSite => s !== null)
      : [];
    return {
      hubHttpUrl:
        typeof raw.hubHttpUrl === "string" && raw.hubHttpUrl.trim()
          ? raw.hubHttpUrl.trim()
          : DEFAULT_LOCAL_CONFIG.hubHttpUrl,
      hubWsUrl:
        typeof raw.hubWsUrl === "string" && raw.hubWsUrl.trim() ? raw.hubWsUrl.trim() : DEFAULT_LOCAL_CONFIG.hubWsUrl,
      extraSites,
    };
  } catch {
    return DEFAULT_LOCAL_CONFIG;
  }
}

function buildManifestJson(cfg: LocalConfig): string {
  const base = JSON.parse(readFileSync(here("manifest.base.json"), "utf8")) as {
    content_scripts: Array<{ matches: string[] }>;
    host_permissions: string[];
  };
  const extraMatches = cfg.extraSites.flatMap((s) => (s.match ? [s.match] : s.hosts.map((h) => `*://${h}/*`)));
  const hubOrigin = `${new URL(cfg.hubHttpUrl).origin}/*`;
  if (base.content_scripts[0]) {
    base.content_scripts[0].matches = [...new Set([...base.content_scripts[0].matches, ...extraMatches])];
  }
  base.host_permissions = [...new Set([hubOrigin, ...base.host_permissions, ...extraMatches])];
  return `${JSON.stringify(base, null, 2)}\n`;
}

const localConfig = loadLocalConfig();

/** build.txt + manifest.json: emitted on the main build with local config merged. */
const stampAndManifest: Plugin = {
  name: "build-stamp-and-manifest",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "build.txt", source: String(Date.now()) });
    if (!script) {
      this.emitFile({ type: "asset", fileName: "manifest.json", source: buildManifestJson(localConfig) });
    }
  },
};

/** A file's bytes as base64 text, for `import x from "file?base64"`. */
const base64: Plugin = {
  name: "base64",
  enforce: "pre",
  async load(id) {
    if (!id.endsWith("?base64")) return null;
    const bytes = await readFile(id.slice(0, -"?base64".length));
    return `export default ${JSON.stringify(bytes.toString("base64"))};`;
  },
};

/** Wrap content scripts in an IIFE so re-injection doesn't redeclare top-level bindings. */
const ownScope: Plugin = {
  name: "own-scope",
  renderChunk(code, chunk) {
    return chunk.name === "content" ? `(() => {\n${code}\n})();\n` : null;
  },
};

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
  define: {
    __CONTEXT_HUB_HTTP__: JSON.stringify(localConfig.hubHttpUrl),
    __CONTEXT_HUB_WS__: JSON.stringify(localConfig.hubWsUrl),
    __CONTEXT_EXTRA_SITES__: JSON.stringify(localConfig.extraSites),
  },
  plugins: [
    base64,
    devReviewPlugin({ catalogPath: here("../../copy/catalog.toml") }),
    svelte(),
    tailwindcss(),
    stampAndManifest,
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
