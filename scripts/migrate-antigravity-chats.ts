#!/usr/bin/env node
// Idempotent one-time (and re-runnable) migration of Antigravity conversations into a local T3 Code
// server's `statev2.sqlite` (`historyOrigin: "v1_import"`).
//
// Examples:
//   node scripts/migrate-antigravity-chats.ts --dry-run
//   node scripts/migrate-antigravity-chats.ts --only "Interactive 3D Demo Apps" --dry-run
//   node scripts/migrate-antigravity-chats.ts --only "Interactive 3D Demo Apps"
//   node scripts/migrate-antigravity-chats.ts --all --include-archived
import { spawn } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { importedThreadIdFor, writeT3ImportBatch, type T3ImportThreadSpec } from "./lib/antigravity-migrate.ts";
import {
  buildMigrationSpecs,
  fetchLiveConversations,
  readSummaryRows,
  type MigrationFilterOptions,
  type T3ProjectRow,
} from "./lib/antigravity-source.ts";

interface CliOptions extends MigrationFilterOptions {
  readonly dryRun: boolean;
  readonly all: boolean;
  readonly replace: boolean;
  readonly noRestart: boolean;
  readonly t3Home: string;
}

interface ServerRuntimeInfo {
  readonly pid: number;
  readonly port: number;
  readonly origin: string;
  readonly serverVersion: string;
}

function printUsage(): void {
  console.log(`Usage: node scripts/migrate-antigravity-chats.ts [options]
  --dry-run            Preview conversations to import without mutating T3
  --only <id|title>    Filter by conversation ID prefix or title substring (repeatable)
  --all                Import all matching conversations (required if --only omitted without --dry-run)
  --include-archived   Include archived Antigravity chats (preserving archived state)
  --include-running    Allow migrating chats currently in RUN_STATE_RUNNING
  --include-reasoning  Include model thinking blocks as T3 reasoning items
  --replace            Re-import already-imported threads that have 0 T3 runs
  --no-restart         Do not stop/restart running local t3 serve daemon
  --provider <id>      T3 provider instance ID (default: antigravity)
  --model <slug>       T3 model slug (default: gemini-4-neon)
  --t3-home <path>     T3 base directory (default: ~/.t3)
  --agy-home <path>    Antigravity data directory (default: ~/.gemini/antigravity)`);
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      "dry-run": { type: "boolean", default: false },
      all: { type: "boolean", default: false },
      only: { type: "string", multiple: true, default: [] },
      "include-archived": { type: "boolean", default: false },
      "include-running": { type: "boolean", default: false },
      "include-reasoning": { type: "boolean", default: false },
      replace: { type: "boolean", default: false },
      "no-restart": { type: "boolean", default: false },
      provider: { type: "string", default: "antigravity" },
      model: { type: "string", default: "gemini-4-neon" },
      "t3-home": { type: "string", default: join(homedir(), ".t3") },
      "agy-home": { type: "string", default: join(homedir(), ".gemini", "antigravity") },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    printUsage();
    process.exit(0);
  }
  return {
    dryRun: values["dry-run"],
    all: values.all,
    only: values.only,
    includeArchived: values["include-archived"],
    includeRunning: values["include-running"],
    includeReasoning: values["include-reasoning"],
    replace: values.replace,
    noRestart: values["no-restart"],
    provider: values.provider,
    model: values.model,
    t3Home: resolve(values["t3-home"]),
    agyHome: resolve(values["agy-home"]),
  };
}

function readRuntimeInfo(t3Home: string): ServerRuntimeInfo | null {
  const path = join(t3Home, "userdata", "server-runtime.json");
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const r = parsed as Record<string, unknown>;
    if (typeof r.pid !== "number" || typeof r.port !== "number" || typeof r.origin !== "string") return null;
    return {
      pid: r.pid,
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
  const logFd = openSync(join(logsDir, "migrate-restart.log"), "a");
  try {
    const child = spawn(bin, ["serve", "--host", "127.0.0.1", "--port", String(runtime.port), "--base-dir", t3Home], {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: { ...process.env, T3CODE_HOME: t3Home },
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
  throw new Error(`Timed out waiting for restarted t3 server on ${runtime.origin}`);
}

function readProjectsAndExisting(dbPath: string): {
  readonly projects: T3ProjectRow[];
  readonly existingIds: Set<string>;
  readonly activeRuns: number;
} {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const projects = db
      .prepare("SELECT project_id, title, workspace_root FROM projection_projects WHERE deleted_at IS NULL")
      .all() as unknown as T3ProjectRow[];
    const existingRows = db
      .prepare("SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL")
      .all() as { thread_id: string }[];
    const runRow = db
      .prepare(
        "SELECT COUNT(*) AS count FROM orchestration_v2_projection_runs WHERE status IN ('queued','running','waiting')",
      )
      .get() as { count?: number } | undefined;
    return { projects, existingIds: new Set(existingRows.map((r) => r.thread_id)), activeRuns: runRow?.count ?? 0 };
  } finally {
    db.close();
  }
}

function formatPlanLine(spec: T3ImportThreadSpec, existingIds: ReadonlySet<string>, replace: boolean): string {
  const tid = importedThreadIdFor(spec.conversationId);
  const state = existingIds.has(tid) ? (replace ? "REPLACE" : "EXISTS ") : "IMPORT ";
  const flags = [spec.archivedAt ? "archived" : "", spec.pinnedAt ? "pinned" : ""].filter(Boolean).join(",");
  const wt = spec.worktreePath ? `wt:${spec.branch ?? "detached"}` : `root:${spec.branch ?? "main"}`;
  return `  [${state}] ${spec.conversationId.slice(0, 8)} | ${String(spec.messages.length).padStart(4)} msgs | ${wt.padEnd(28)} | ${spec.title}${flags ? ` (${flags})` : ""}`;
}

function printPlan(
  specs: readonly T3ImportThreadSpec[],
  existingIds: ReadonlySet<string>,
  skipped: readonly string[],
  replace: boolean,
): void {
  console.log(`\nMigration plan (${String(specs.length)} candidate(s), ${String(skipped.length)} skipped):`);
  for (const spec of specs) console.log(formatPlanLine(spec, existingIds, replace));
  if (skipped.length === 0) return;
  console.log("Skipped:");
  for (const line of skipped) console.log(`  - ${line}`);
}

async function applyMigration(opts: CliOptions, dbPath: string, specs: readonly T3ImportThreadSpec[]): Promise<void> {
  const runtime = opts.noRestart ? null : readRuntimeInfo(opts.t3Home);
  const wasRunning = runtime !== null && isPidAlive(runtime.pid);
  if (wasRunning) {
    console.log(`\nStopping t3 serve (pid ${String(runtime.pid)}, ${runtime.origin}) for atomic import...`);
    await stopT3Server(runtime);
  }
  const backupPath = `${dbPath}.pre-agy-migrate-${String(Date.now())}.bak`;
  copyFileSync(dbPath, backupPath);
  console.log(`Backed up statev2.sqlite -> ${backupPath}`);
  try {
    const db = new DatabaseSync(dbPath);
    try {
      const results = writeT3ImportBatch(db, specs, { replace: opts.replace });
      console.log("\nResults:");
      for (const r of results) console.log(`  ${r.status.padEnd(16)} ${r.threadId} (${String(r.messageCount)} msgs)`);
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

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.dryRun && !opts.all && opts.only.length === 0) {
    throw new Error("Pass --dry-run, --only <id|title>, or --all.");
  }
  const dbPath = join(opts.t3Home, "userdata", "statev2.sqlite");
  if (!existsSync(dbPath)) throw new Error(`T3 database not found at ${dbPath}`);

  const [liveMap, summaries] = await Promise.all([
    fetchLiveConversations(),
    Promise.resolve(readSummaryRows(opts.agyHome)),
  ]);
  const { projects, existingIds, activeRuns } = readProjectsAndExisting(dbPath);
  const { specs, skipped } = buildMigrationSpecs(opts, summaries, liveMap, projects);
  printPlan(specs, existingIds, skipped, opts.replace);

  if (opts.dryRun || specs.length === 0) {
    console.log(opts.dryRun ? "\nDry run complete; no changes written." : "\nNothing to migrate.");
    return;
  }
  if (activeRuns > 0 && !opts.noRestart) {
    throw new Error(`Refusing to restart T3 while ${String(activeRuns)} T3 run(s) are active.`);
  }
  await applyMigration(opts, dbPath, specs);
}

await main();
