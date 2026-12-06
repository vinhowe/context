// The renderer the behavior test drives, built once for what it's built from: a run with nothing
// changed since the last (the same sources, the hub's protocol, the build's config, the lockfile)
// reuses that build instead of spending seconds on the same one. Kept apart from out/, which is
// the app's.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const CACHE = resolve(import.meta.dirname, "../../node_modules/.cache/behavior");
/** Builds kept, the most recently used. */
const KEEP = 6;
const SKIP = new Set(["node_modules", "out", ".DS_Store"]);

/** Every file under `path`, in a fixed order. */
function files(path: string): string[] {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path)
    .sort()
    .filter((name) => !SKIP.has(name))
    .flatMap((name) => files(join(path, name)));
}

/** A hash of everything `app`'s renderer is built from. */
function sources(app: string): string {
  const repo = resolve(app, "../..");
  const inApp = ["src/renderer", "src/shared", "src/preload", "electron.vite.config.ts", "svelte.config.js"];
  const inRepo = [
    "hub",
    "copy/catalog.toml",
    "packages/agents",
    "packages/dev-review",
    "packages/issues",
    "packages/ui",
    "packages/ui-theme",
    "pnpm-lock.yaml",
    "tsconfig.base.json",
  ];
  const paths = [...inApp.map((p) => join(app, p)), join(app, "package.json"), ...inRepo.map((p) => join(repo, p))];
  const hash = createHash("sha1");
  for (const file of paths.flatMap(files)) hash.update(`${relative(repo, file)}\0`).update(readFileSync(file));
  return hash.digest("hex").slice(0, 16);
}

/** All but the KEEP builds used last go. */
function prune(): void {
  const builds = readdirSync(CACHE)
    .map((name) => ({ path: join(CACHE, name), used: statSync(join(CACHE, name)).mtimeMs }))
    .sort((a, b) => b.used - a.used);
  for (const { path } of builds.slice(KEEP)) rmSync(path, { recursive: true, force: true });
}

/** `app`'s renderer, built (or as last built from the same sources); where it is. */
export function built(app: string): string {
  const dir = join(CACHE, sources(app));
  if (!existsSync(join(dir, "renderer/index.html"))) {
    const fresh = `${dir}-${String(process.pid)}`; // a run beside this one may be building it too
    const vite = join(app, "node_modules/.bin/electron-vite");
    execFileSync(vite, ["build", "--outDir", fresh], { cwd: app, stdio: "ignore" });
    rmSync(dir, { recursive: true, force: true });
    renameSync(fresh, dir);
  }
  const now = new Date();
  utimesSync(dir, now, now);
  prune();
  return join(dir, "renderer");
}
