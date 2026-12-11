#!/usr/bin/env node
// Idempotent native-resume migration of active, non-scratchpad Claude Desktop and Codex Desktop
// conversations into a local T3 Code server's `statev2.sqlite`.
//
// Examples:
//   # 1. On macOS (photon), export Claude Desktop metadata + Codex pinned IDs once:
//   node scripts/migrate-desktop-sessions.ts --export-manifest ~/desktop-manifest.json
//
//   # 2. Preview on any host (dry-run):
//   node scripts/migrate-desktop-sessions.ts --manifest ~/desktop-manifest.json --host vin@neutron --dry-run
//
//   # 3. Pilot one thread, then migrate all:
//   node scripts/migrate-desktop-sessions.ts --manifest ~/desktop-manifest.json --host local --only "<id|title>"
//   node scripts/migrate-desktop-sessions.ts --manifest ~/desktop-manifest.json --host local --all
import { spawn } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import {
  buildClaudeMigrationSpecs,
  readClaudeDesktopSessions,
  type ClaudeDesktopSessionRecord,
} from "./lib/claude-source.ts";
import { buildCodexMigrationSpecs, readCodexGlobalPinnedIds } from "./lib/codex-source.ts";
import { nativeImportThreadId, type NativeImportThreadSpec } from "./lib/t3-import-types.ts";
import { listOwnedNativeSessionKeys, writeNativeImportBatch } from "./lib/t3-native-import.ts";

type SourceFilter = "claude" | "codex" | "all";

interface DesktopManifest {
  readonly version: 1;
  readonly exportedAt: string;
  readonly claudeSessions: readonly ClaudeDesktopSessionRecord[];
  readonly codexPinnedThreadIds: readonly string[];
}

interface CliOptions {
  readonly exportManifest: string | null;
  readonly manifest: string | null;
  readonly source: SourceFilter;
  readonly hosts: readonly string[];
  readonly only: readonly string[];
  readonly all: boolean;
  readonly replace: boolean;
  readonly dryRun: boolean;
  readonly noRestart: boolean;
  readonly waitIdle: boolean;
  readonly t3Home: string;
  readonly codexHome: string;
  readonly claudeAppDir: string;
  readonly claudeConfigDirs: readonly string[];
}

interface ServerRuntimeInfo {
  readonly pid: number;
  readonly host: string;
  readonly port: number;
  readonly origin: string;
  readonly serverVersion: string;
}

function printUsage(): void {
  console.log(`Usage: node scripts/migrate-desktop-sessions.ts [options]
  --export-manifest <file>  Export Claude Desktop metadata + Codex pins from macOS and exit
  --manifest <file>         Manifest JSON exported from macOS (for Claude metadata & Codex pins)
  --source <claude|codex|all>  Which sources to migrate (default: all)
  --host <host>             Claude Desktop sshHost filter ('local', 'vin@neutron', etc.; repeatable)
  --only <id|title>         Filter by native session ID prefix or title substring (repeatable)
  --all                     Migrate all matching threads (required without --dry-run or --only)
  --replace                 Re-import already-imported threads that have 0 T3 runs
  --dry-run                 Preview migration plan without modifying statev2.sqlite
  --no-restart              Do not stop/restart local t3 serve
  --wait-idle               Wait until 0 active T3 runs before stopping t3 serve
  --t3-home <path>          T3 base directory (default: ~/.t3)
  --codex-home <path>       Codex directory (default: ~/.codex)
  --claude-app-dir <path>   macOS Claude app support dir (default: ~/Library/Application Support/Claude)
  --claude-config-dir <dir> Claude CLI config dir containing projects/*.jsonl (repeatable)`);
}

function parseSourceFilter(raw: string): SourceFilter {
  if (raw === "claude" || raw === "codex" || raw === "all") return raw;
  throw new Error(`Invalid --source '${raw}'. Expected claude, codex, or all.`);
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      "export-manifest": { type: "string" },
      manifest: { type: "string" },
      source: { type: "string", default: "all" },
      host: { type: "string", multiple: true, default: [] },
      only: { type: "string", multiple: true, default: [] },
      all: { type: "boolean", default: false },
      replace: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "no-restart": { type: "boolean", default: false },
      "wait-idle": { type: "boolean", default: false },
      "t3-home": { type: "string", default: join(homedir(), ".t3") },
      "codex-home": { type: "string", default: join(homedir(), ".codex") },
      "claude-app-dir": { type: "string", default: join(homedir(), "Library", "Application Support", "Claude") },
      "claude-config-dir": { type: "string", multiple: true, default: [] },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    printUsage();
    process.exit(0);
  }
  return {
    exportManifest: values["export-manifest"] ? resolve(values["export-manifest"]) : null,
    manifest: values.manifest ? resolve(values.manifest) : null,
    source: parseSourceFilter(values.source),
    hosts: values.host,
    only: values.only,
    all: values.all,
    replace: values.replace,
    dryRun: values["dry-run"],
    noRestart: values["no-restart"],
    waitIdle: values["wait-idle"],
    t3Home: resolve(values["t3-home"]),
    codexHome: resolve(values["codex-home"]),
    claudeAppDir: resolve(values["claude-app-dir"]),
    claudeConfigDirs: values["claude-config-dir"].map((dir) => resolve(dir)),
  };
}

function exportDesktopManifest(opts: CliOptions, outPath: string): void {
  const claudeSessions = readClaudeDesktopSessions(opts.claudeAppDir).filter((rec) => !rec.isArchived);
  const codexPinnedThreadIds = readCodexGlobalPinnedIds(opts.codexHome);
  const manifest: DesktopManifest = {
    version: 1,
    exportedAt: new Date().toISOString(),
    claudeSessions,
    codexPinnedThreadIds,
  };
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(
    `Exported ${String(claudeSessions.length)} active Claude Desktop session(s) and ${String(codexPinnedThreadIds.length)} Codex pinned ID(s) -> ${outPath}`,
  );
}

function loadManifest(opts: CliOptions): DesktopManifest | null {
  if (!opts.manifest) return null;
  if (!existsSync(opts.manifest)) throw new Error(`Manifest file not found: ${opts.manifest}`);
  return JSON.parse(readFileSync(opts.manifest, "utf8")) as DesktopManifest;
}

function readRuntimeInfo(t3Home: string): ServerRuntimeInfo | null {
  const path = join(t3Home, "userdata", "server-runtime.json");
  if (!existsSync(path)) return null;
  try {
    const r = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if (typeof r.pid !== "number" || typeof r.port !== "number" || typeof r.origin !== "string") return null;
    return {
      pid: r.pid,
      host: typeof r.host === "string" ? r.host : "127.0.0.1",
      port: r.port,
      origin: r.origin,
      serverVersion: typeof r.serverVersion === "string" ? r.serverVersion : "0.1.13",
    };
  } catch {
    return null;
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopT3Server(runtime: ServerRuntimeInfo): Promise<void> {
  if (!isPidAlive(runtime.pid)) return;
  process.kill(runtime.pid, "SIGTERM");
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (!isPidAlive(runtime.pid)) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for t3 serve (pid ${String(runtime.pid)}) to stop.`);
}

async function restartT3Server(t3Home: string, runtime: ServerRuntimeInfo): Promise<void> {
  const bin = join(t3Home, "runtime", "versions", runtime.serverVersion, "t3");
  if (!existsSync(bin)) throw new Error(`T3 runtime binary not found at ${bin}`);
  const logsDir = join(t3Home, "userdata", "logs");
  mkdirSync(logsDir, { recursive: true });
  const logFd = openSync(join(logsDir, "desktop-migrate-restart.log"), "a");
  try {
    const args = ["serve", "--host", runtime.host, "--port", String(runtime.port), "--base-dir", t3Home];
    const child = spawn(bin, args, {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: { ...process.env, T3CODE_HOME: t3Home, T3CODE_NO_BROWSER: "1" },
    });
    child.unref();
  } finally {
    closeSync(logFd);
  }
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${runtime.origin}/.well-known/t3/environment`, { signal: AbortSignal.timeout(1_000) });
      if (res.ok) return;
    } catch {
      // Starting.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for restarted t3 serve on ${runtime.origin}`);
}

interface DbInspectResult {
  readonly existingThreadIds: Set<string>;
  readonly ownedNativeKeys: Set<string>;
  readonly activeRuns: number;
}

function inspectT3Db(dbPath: string): DbInspectResult {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const existingRows = db
      .prepare("SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL")
      .all() as { thread_id: string }[];
    const runRow = db
      .prepare(
        "SELECT COUNT(*) AS count FROM orchestration_v2_projection_runs WHERE status IN ('preparing','queued','starting','running','waiting')",
      )
      .get() as { count?: number } | undefined;
    return {
      existingThreadIds: new Set(existingRows.map((r) => r.thread_id)),
      ownedNativeKeys: listOwnedNativeSessionKeys(db),
      activeRuns: runRow?.count ?? 0,
    };
  } finally {
    db.close();
  }
}

async function waitForIdleRuns(dbPath: string): Promise<void> {
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    if (inspectT3Db(dbPath).activeRuns === 0) return;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error("Timed out waiting for active T3 runs to finish.");
}

function classifySpecState(spec: NativeImportThreadSpec, dbState: DbInspectResult, replace: boolean): string {
  const threadId = nativeImportThreadId(spec.providerInstanceId, spec.nativeSessionId);
  if (dbState.existingThreadIds.has(threadId)) return replace ? "REPLACE" : "EXISTS ";
  if (dbState.ownedNativeKeys.has(`${spec.driver}:${spec.nativeSessionId}`)) return "OWNED  ";
  return "IMPORT ";
}

function printPlan(
  specs: readonly NativeImportThreadSpec[],
  dbState: DbInspectResult,
  missingTranscripts: number,
  replace: boolean,
): void {
  console.log(
    `\nMigration plan (${String(specs.length)} candidate(s), ${String(missingTranscripts)} Claude missing transcript):`,
  );
  for (const spec of specs) {
    const state = classifySpecState(spec, dbState, replace);
    const kind = spec.driver === "claudeAgent" ? "claude" : "codex ";
    const pin = spec.pinnedAt ? " [pinned]" : "";
    const wt = spec.worktreePath ? " [wt]" : "";
    console.log(
      `  [${state}] ${kind} | ${spec.nativeSessionId.slice(0, 8)} | ${String(spec.messages.length).padStart(4)} msgs | ${spec.workspaceRoot}${wt} | ${spec.title}${pin}`,
    );
  }
}

async function collectSpecs(
  opts: CliOptions,
  manifest: DesktopManifest | null,
): Promise<{ readonly specs: NativeImportThreadSpec[]; readonly missingTranscripts: number }> {
  const specs: NativeImportThreadSpec[] = [];
  let missingTranscripts = 0;

  if (opts.source === "claude" || opts.source === "all") {
    const records = manifest ? manifest.claudeSessions : readClaudeDesktopSessions(opts.claudeAppDir);
    const claude = await buildClaudeMigrationSpecs(records, {
      hosts: opts.hosts,
      only: opts.only,
      claudeConfigDirs: opts.claudeConfigDirs.length > 0 ? opts.claudeConfigDirs : undefined,
    });
    specs.push(...claude.specs);
    missingTranscripts = claude.skippedMissingTranscript;
  }

  if (opts.source === "codex" || opts.source === "all") {
    const pinnedSet = new Set([...(manifest?.codexPinnedThreadIds ?? []), ...readCodexGlobalPinnedIds(opts.codexHome)]);
    const codexSpecs = await buildCodexMigrationSpecs({
      codexHome: opts.codexHome,
      only: opts.only,
      pinnedThreadIds: pinnedSet,
    });
    specs.push(...codexSpecs);
  }

  return { specs, missingTranscripts };
}

async function applyMigration(
  opts: CliOptions,
  dbPath: string,
  specs: readonly NativeImportThreadSpec[],
): Promise<void> {
  const runtime = opts.noRestart ? null : readRuntimeInfo(opts.t3Home);
  const wasRunning = runtime !== null && isPidAlive(runtime.pid);
  if (wasRunning) {
    console.log(`\nStopping t3 serve (pid ${String(runtime.pid)}, ${runtime.origin}) for atomic import...`);
    await stopT3Server(runtime);
  }
  const backupPath = `${dbPath}.pre-desktop-migrate-${String(Date.now())}.bak`;
  copyFileSync(dbPath, backupPath);
  console.log(`Backed up statev2.sqlite -> ${backupPath}`);
  try {
    const db = new DatabaseSync(dbPath);
    try {
      const results = writeNativeImportBatch(db, specs, { replace: opts.replace });
      console.log("\nResults:");
      for (const r of results) {
        const omit = r.omittedCount > 0 ? `, ${String(r.omittedCount)} omitted` : "";
        console.log(`  ${r.status.padEnd(16)} ${r.threadId} (${String(r.messageCount)} msgs${omit})`);
      }
    } finally {
      db.close();
    }
  } finally {
    if (wasRunning) {
      console.log(`Restarting t3 serve on ${runtime.origin}...`);
      await restartT3Server(opts.t3Home, runtime);
      console.log("t3 serve is back online.");
    }
  }
}

async function ensureReadyForMutation(opts: CliOptions, dbPath: string, activeRuns: number): Promise<void> {
  if (activeRuns === 0 || opts.noRestart) return;
  if (!opts.waitIdle) {
    throw new Error(`Refusing to restart T3 while ${String(activeRuns)} T3 run(s) are active (use --wait-idle).`);
  }
  console.log(`\nWaiting for ${String(activeRuns)} active T3 run(s) to finish...`);
  await waitForIdleRuns(dbPath);
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.exportManifest) {
    exportDesktopManifest(opts, opts.exportManifest);
    return;
  }
  if (!opts.dryRun && !opts.all && opts.only.length === 0) {
    throw new Error("Pass --dry-run, --only <id|title>, or --all.");
  }
  const dbPath = join(opts.t3Home, "userdata", "statev2.sqlite");
  if (!existsSync(dbPath)) throw new Error(`T3 database not found at ${dbPath}`);

  const { specs, missingTranscripts } = await collectSpecs(opts, loadManifest(opts));
  const dbState = inspectT3Db(dbPath);
  printPlan(specs, dbState, missingTranscripts, opts.replace);

  if (opts.dryRun || specs.length === 0) {
    console.log(opts.dryRun ? "\nDry run complete; no changes written." : "\nNothing to migrate.");
    return;
  }
  await ensureReadyForMutation(opts, dbPath, dbState.activeRuns);
  await applyMigration(opts, dbPath, specs);
}

await main();
