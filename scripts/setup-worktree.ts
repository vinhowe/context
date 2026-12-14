#!/usr/bin/env node
// T3 Code worktree setup entrypoint (`t3.json` `runOnWorktreeCreate: true`).
// Coordinates concurrent agent startup via `.t3/setup-{running,done,failed}` markers, runs
// frozen-lockfile install (which invokes `prepare-worktree.ts`), checks pnpm hardlink filesystem
// parity, and symlinks local untracked config files from the main checkout.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const WORKTREE = resolve(import.meta.dirname, "..");

export const LOCAL_CONFIG_FILES = [
  ".env",
  "apps/canvas-ipad/Configs/Local.xcconfig",
  "apps/canvas-share-worker/wrangler.local.jsonc",
  "apps/canvas-share-worker/.dev.vars",
  "packages/context/local.config.json",
] as const;

export interface SetupMarkerPaths {
  readonly dir: string;
  readonly running: string;
  readonly done: string;
  readonly failed: string;
}

export function setupMarkerPaths(worktree: string): SetupMarkerPaths {
  const dir = join(worktree, ".t3");
  return {
    dir,
    running: join(dir, "setup-running"),
    done: join(dir, "setup-done"),
    failed: join(dir, "setup-failed"),
  };
}

export function beginSetupMarkers(worktree: string, pid = process.pid): SetupMarkerPaths {
  const paths = setupMarkerPaths(worktree);
  rmSync(paths.done, { force: true });
  rmSync(paths.failed, { force: true });
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.running, `${String(pid)}\n`, "utf8");
  return paths;
}

export function finishSetupMarkers(paths: SetupMarkerPaths, code: number, detail = ""): void {
  if (code === 0) {
    writeFileSync(paths.done, "", "utf8");
  } else {
    const suffix = detail.trim() ? `\n${detail.trim()}\n` : "\n";
    writeFileSync(paths.failed, `Setup exited with code ${String(code)}.${suffix}`, "utf8");
  }
  rmSync(paths.running, { force: true });
}

export function linkLocalConfigs(
  projectRoot: string,
  worktree: string,
  files: readonly string[] = LOCAL_CONFIG_FILES,
): string[] {
  if (resolve(projectRoot) === resolve(worktree)) return [];
  const linked: string[] = [];
  for (const rel of files) {
    const source = join(projectRoot, rel);
    const sourceStat = lstatSync(source, { throwIfNoEntry: false });
    if (!sourceStat?.isFile()) continue;
    const target = join(worktree, rel);
    const existing = lstatSync(target, { throwIfNoEntry: false });
    // Never overwrite a real file the user created directly inside the worktree.
    if (existing && !existing.isSymbolicLink()) continue;
    if (existing) rmSync(target);
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(source, target);
    linked.push(rel);
  }
  return linked;
}

export function parseStoreDirFromModulesYaml(source: string): string | null {
  const match = /^storeDir:\s*(.+?)\s*$/m.exec(source);
  const raw = match?.[1]?.trim();
  if (!raw) return null;
  if ((raw.startsWith("'") && raw.endsWith("'")) || (raw.startsWith('"') && raw.endsWith('"'))) {
    return raw.slice(1, -1);
  }
  return raw;
}

export function checkPnpmStoreDevice(worktree: string): string | null {
  const modulesYaml = join(worktree, "node_modules", ".modules.yaml");
  if (!existsSync(modulesYaml)) return null;
  const storeDir = parseStoreDirFromModulesYaml(readFileSync(modulesYaml, "utf8"));
  if (!storeDir || !existsSync(storeDir)) return null;
  const storeDev = statSync(storeDir).dev;
  const worktreeDev = statSync(join(worktree, "node_modules")).dev;
  if (storeDev === worktreeDev) return null;
  return [
    "WARNING: pnpm store is on a different filesystem than this worktree.",
    `  store:    ${storeDir}`,
    `  worktree: ${worktree}`,
    "pnpm cannot hardlink across filesystems, so installs copy packages instead of linking.",
    `  Fix: pnpm config set store-dir ${JSON.stringify(join(dirname(worktree), ".pnpm-store"))} --global`,
  ].join("\n");
}

function resolveProjectRoot(worktree: string): string | null {
  const envRoot = process.env.T3CODE_PROJECT_ROOT?.trim();
  if (envRoot && existsSync(envRoot)) return resolve(envRoot);
  try {
    const commonDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: worktree,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return commonDir ? dirname(commonDir) : null;
  } catch {
    return null;
  }
}

function installEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const diskTmp = join(homedir(), ".cache", "tmp");
  if (!env.TMPDIR && existsSync(diskTmp)) env.TMPDIR = diskTmp;
  return env;
}

async function runSetup(): Promise<void> {
  const markers = beginSetupMarkers(WORKTREE);
  let failureDetail = "";
  let cancelSignal: NodeJS.Signals | undefined;
  let activeInstall: ChildProcess | undefined;

  process.on("uncaughtExceptionMonitor", (error) => {
    failureDetail = error.stack ?? String(error);
  });
  process.on("exit", (code) => {
    finishSetupMarkers(markers, code, failureDetail);
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      cancelSignal = signal;
      if (activeInstall) activeInstall.kill(signal);
      else process.exit(1);
    });
  }

  const install = spawn("pnpm", ["install", "--frozen-lockfile"], {
    cwd: WORKTREE,
    env: installEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  activeInstall = install;
  let tail = "";
  for (const [stream, out] of [
    [install.stdout, process.stdout],
    [install.stderr, process.stderr],
  ] as const) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
      out.write(chunk);
      tail = (tail + chunk).slice(-8_000);
    });
  }
  const status = await new Promise<number | null>((done) => install.on("close", done));
  activeInstall = undefined;
  if (status !== 0 || cancelSignal) {
    failureDetail = cancelSignal ? `Cancelled by ${cancelSignal}.` : tail.trimEnd().split("\n").slice(-30).join("\n");
    process.exit(status ?? 1);
  }

  const storeWarning = checkPnpmStoreDevice(WORKTREE);
  if (storeWarning) process.stderr.write(`\n${storeWarning}\n\n`);

  const projectRoot = resolveProjectRoot(WORKTREE);
  if (projectRoot) {
    const linked = linkLocalConfigs(projectRoot, WORKTREE);
    if (linked.length > 0) {
      console.log(`Linked local configs from ${projectRoot}: ${linked.join(", ")}`);
    }
  }
}

if (process.argv[1] === import.meta.filename) {
  await runSetup();
}
