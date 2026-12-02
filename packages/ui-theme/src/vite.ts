import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import type { Plugin } from "vite";

export interface CanvasFontsPluginOptions {
  readonly fontsDir: string;
  readonly fallbackFontsDir: string;
  /** Explicit build output directory (e.g. SvelteKit adapter-static output). When omitted, follows Vite's resolved `build.outDir`. */
  readonly buildDir?: string;
  /** Optional Vite plugin name override (defaults to `"canvas-fonts"`). */
  readonly name?: string;
}

interface FontSource {
  readonly dir: string;
  readonly allowed: ReadonlySet<string>;
}

function sendNotFound(res: ServerResponse): void {
  res.statusCode = 404;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.end("Not found");
}

function isSafeFontFilename(name: string): boolean {
  if (!name.endsWith(".ttf")) return false;
  return !["/", "\\", "..", "\0"].some((bad) => name.includes(bad));
}

function parseFontName(rawUrl: string | undefined, allowed: ReadonlySet<string>): string | null {
  const pathOnly = (rawUrl ?? "/").split("?")[0] ?? "/";
  try {
    const decoded = decodeURIComponent(pathOnly);
    const name = decoded.replace(/^\/+/, "");
    return isSafeFontFilename(name) && allowed.has(name) ? name : null;
  } catch {
    return null;
  }
}

function serveFontRequest(source: FontSource, req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendNotFound(res);
    return;
  }
  const name = parseFontName(req.url, source.allowed);
  if (!name) {
    sendNotFound(res);
    return;
  }
  const filePath = resolve(source.dir, name);
  if (dirname(filePath) !== source.dir) {
    sendNotFound(res);
    return;
  }
  try {
    const bytes = readFileSync(filePath);
    res.statusCode = 200;
    res.setHeader("Content-Type", "font/ttf");
    res.setHeader("Content-Length", String(bytes.byteLength));
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(req.method === "HEAD" ? undefined : bytes);
  } catch {
    sendNotFound(res);
  }
}

function copyFontsToBuild(srcDir: string, dstDir: string): void {
  if (!existsSync(srcDir)) return;
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    if (entry.endsWith(".ttf") || entry.endsWith(".txt")) {
      copyFileSync(resolve(srcDir, entry), resolve(dstDir, entry));
    }
  }
}

function listAllowedTtfs(dir: string): Set<string> {
  return new Set(existsSync(dir) ? readdirSync(dir).filter((entry) => entry.endsWith(".ttf")) : []);
}

/** Serve Canvas `.ttf` fonts in dev/preview and copy them into the build output directory. */
export function canvasFontsPlugin(options: CanvasFontsPluginOptions): Plugin {
  const primary: FontSource = { dir: options.fontsDir, allowed: listAllowedTtfs(options.fontsDir) };
  const fallback: FontSource = { dir: options.fallbackFontsDir, allowed: listAllowedTtfs(options.fallbackFontsDir) };
  let resolvedOutDir = options.buildDir ?? "";

  const copyAll = (targetDir: string): void => {
    if (!targetDir) return;
    copyFontsToBuild(primary.dir, resolve(targetDir, "assets/fonts"));
    copyFontsToBuild(fallback.dir, resolve(targetDir, "assets/fallback-fonts"));
  };

  const middleware = (req: IncomingMessage, res: ServerResponse): void => {
    serveFontRequest(primary, req, res);
  };
  const fallbackMiddleware = (req: IncomingMessage, res: ServerResponse): void => {
    serveFontRequest(fallback, req, res);
  };

  const plugin: Plugin = {
    name: options.name ?? "canvas-fonts",
    configResolved(config) {
      if (!options.buildDir) {
        resolvedOutDir = resolve(config.root, config.build.outDir);
      }
    },
    configureServer(server) {
      server.middlewares.use("/assets/fonts", middleware);
      server.middlewares.use("/assets/fallback-fonts", fallbackMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use("/assets/fonts", middleware);
      server.middlewares.use("/assets/fallback-fonts", fallbackMiddleware);
    },
    closeBundle() {
      if (options.buildDir) {
        if (existsSync(options.buildDir)) copyAll(options.buildDir);
      } else {
        copyAll(resolvedOutDir);
      }
    },
  };

  if (options.buildDir) {
    const explicitDir = options.buildDir;
    plugin.buildApp = {
      order: "post",
      handler() {
        copyAll(explicitDir);
        return Promise.resolve();
      },
    };
  }

  return plugin;
}
