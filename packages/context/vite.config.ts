// Builds the unpacked Chrome extension into dist/: service worker, settings page, content script,
// and manifest.json merged with optional gitignored `local.config.json` overrides.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

const here = (p: string) => resolve(import.meta.dirname, p);

interface ExtraSite {
  app: string;
  hosts: string[];
  match?: string | undefined;
}

interface LocalConfig {
  hubHttpUrl: string;
  extraSites: ExtraSite[];
}

const DEFAULT_LOCAL_CONFIG: LocalConfig = {
  hubHttpUrl: "http://127.0.0.1:9330",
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
    const hub = typeof raw.hubHttpUrl === "string" && raw.hubHttpUrl.trim() ? raw.hubHttpUrl.trim() : "";
    return { hubHttpUrl: hub || DEFAULT_LOCAL_CONFIG.hubHttpUrl, extraSites };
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
const script = process.env.CONTEXT_SCRIPT;

const stampAndManifest: Plugin = {
  name: "build-stamp-and-manifest",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "build.txt", source: String(Date.now()) });
    if (!script) this.emitFile({ type: "asset", fileName: "manifest.json", source: buildManifestJson(localConfig) });
  },
};

const base64: Plugin = {
  name: "base64",
  enforce: "pre",
  async load(id) {
    if (!id.endsWith("?base64")) return null;
    const bytes = await readFile(id.slice(0, -"?base64".length));
    return `export default ${JSON.stringify(bytes.toString("base64"))};`;
  },
};

const ownScope: Plugin = {
  name: "own-scope",
  renderChunk(code, chunk) {
    return chunk.name === "content" ? `(() => {\n${code}\n})();\n` : null;
  },
};

const pages = {
  outDir: "dist",
  rolldownOptions: {
    input: { background: here("src/background.ts"), settings: here("settings.html") },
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
    __CONTEXT_EXTRA_SITES__: JSON.stringify(localConfig.extraSites),
  },
  plugins: [base64, stampAndManifest, ownScope],
  resolve: { alias: { $shared: here("../../apps/sidebar/src/shared") } },
  build: script ? contentScript(script) : pages,
});
