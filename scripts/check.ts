// `pnpm check`: changed-scoped and cached by default; pass `--all` for a full monorepo run,
// `--no-cache` to bypass the passing-run cache, `--staged` for pre-commit checks, or `--since <ref>`
// to diff against a ref. Both `.githooks/pre-commit` and `.githooks/pre-push` run it. The
// renderer's behavior test stays manual (`pnpm test:behavior`).
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import {
  computeCheckFingerprint,
  detectChangedFiles,
  isCacheSatisfied,
  loadWorkspaces,
  planCheckScope,
  readCheckCache,
  type ScopePlan,
  syncKnipCache,
  writeCheckCache,
} from "./check-scope.ts";

const ROOT = join(import.meta.dirname, "..");
const CACHE_ROOT = join(ROOT, "node_modules/.cache");
const COMPILE_CACHE = join(CACHE_ROOT, "node-compile");
const CHECK_CACHE = join(CACHE_ROOT, "check-state.json");
const KNIP_CACHE = join(CACHE_ROOT, "knip");
const KNIP_PROD_CACHE = join(CACHE_ROOT, "knip-prod");
const WORKSPACE_CONCURRENCY = String(Math.max(2, Math.min(4, Math.floor(availableParallelism() / 2))));

type Task = [name: string, command: string, args: string[]];

interface CliOpts {
  readonly all: boolean;
  readonly noCache: boolean;
  readonly staged: boolean;
  readonly since: string | null;
}

interface Result {
  readonly name: string;
  readonly ok: boolean;
  readonly ms: number;
  readonly output: string;
}

function parseArgs(argv: readonly string[]): CliOpts {
  const sinceIdx = argv.indexOf("--since");
  const since = sinceIdx >= 0 ? (argv[sinceIdx + 1] ?? null) : null;
  if (sinceIdx >= 0 && (!since || since.startsWith("-"))) throw new Error("--since needs a Git ref");
  if (since && argv.includes("--staged")) throw new Error("--since and --staged select different baselines");
  return {
    all: argv.includes("--all"),
    noCache: argv.includes("--no-cache"),
    staged: argv.includes("--staged"),
    since,
  };
}

function scriptTestFiles(): string[] {
  return (readdirSync(join(ROOT, "scripts"), { recursive: true }) as string[])
    .filter((f) => f.endsWith(".test.ts"))
    .sort()
    .map((f) => `scripts/${f}`);
}

function buildFilterArgs(names: readonly string[], script: string): string[] {
  const filters = names.flatMap((n) => ["--filter", n]);
  return ["--loglevel=silent", `--workspace-concurrency=${WORKSPACE_CONCURRENCY}`, ...filters, "run", script];
}

function addKnipTasks(tasks: Task[]): void {
  const cacheOk = syncKnipCache(ROOT, KNIP_CACHE);
  const prodCacheOk = syncKnipCache(ROOT, KNIP_PROD_CACHE);
  const baseArgs = ["exec", "knip", "--no-progress", "--no-config-hints"];
  tasks.push(["knip", "pnpm", cacheOk ? [...baseArgs, "--cache", "--cache-location", KNIP_CACHE] : baseArgs]);
  const prodBase = [...baseArgs, "--production", "--include", "files,dependencies,unlisted"];
  tasks.push([
    "knip:prod",
    "pnpm",
    prodCacheOk ? [...prodBase, "--cache", "--cache-location", KNIP_PROD_CACHE] : prodBase,
  ]);
}

function addLintAndFormatTasks(tasks: Task[], plan: ScopePlan): void {
  if (plan.fullScope) {
    tasks.push(["lint:ts", "pnpm", ["--loglevel=silent", "lint:ts"]]);
    tasks.push(["lint:svelte", "pnpm", ["--loglevel=silent", "lint:svelte"]]);
    tasks.push(["format", "pnpm", ["--loglevel=silent", "format:check"]]);
    return;
  }
  if (plan.tsLintFiles.length > 0) {
    tasks.push([
      "lint:ts",
      "node_modules/.bin/oxlint",
      [
        "--config",
        ".oxlintrc.json",
        "--type-aware",
        "--report-unused-disable-directives-severity=error",
        ...plan.tsLintFiles,
      ],
    ]);
  }
  if (plan.svelteLintFiles.length > 0) {
    tasks.push([
      "lint:svelte",
      "node",
      [
        "--max-old-space-size=6144",
        "node_modules/eslint/bin/eslint.js",
        "--cache",
        "--cache-location",
        "node_modules/.cache/eslint/",
        "--cache-strategy",
        "content",
        "--no-warn-ignored",
        ...plan.svelteLintFiles,
      ],
    ]);
  }
  if (plan.formatFiles.length > 0) {
    tasks.push([
      "format",
      "pnpm",
      [
        "exec",
        "prettier",
        "--check",
        "--log-level",
        "warn",
        "--cache",
        "--cache-location",
        "node_modules/.cache/prettier",
        ...plan.formatFiles,
      ],
    ]);
  }
}

function addWorkspaceTask(
  tasks: Task[],
  plan: ScopePlan,
  spec: { readonly name: string; readonly script: string; readonly workspaces: readonly { readonly name: string }[] },
): void {
  if (plan.fullScope) {
    tasks.push([
      spec.name,
      "pnpm",
      ["--loglevel=silent", "-r", `--workspace-concurrency=${WORKSPACE_CONCURRENCY}`, spec.script],
    ]);
  } else if (spec.workspaces.length > 0) {
    tasks.push([
      spec.name,
      "pnpm",
      buildFilterArgs(
        spec.workspaces.map((w) => w.name),
        spec.script,
      ),
    ]);
  }
}

function buildTasks(plan: ScopePlan, opts: CliOpts, base: string | null): Task[] {
  const tasks: Task[] = [];
  addWorkspaceTask(tasks, plan, { name: "types", script: "typecheck", workspaces: plan.typecheckWorkspaces });
  if (plan.runScriptsTypecheck) tasks.push(["types/scripts", "pnpm", ["exec", "tsgo", "-p", "."]]);
  addLintAndFormatTasks(tasks, plan);
  if (plan.runKnip) addKnipTasks(tasks);
  const ratchetArgs = opts.staged ? ["--staged"] : base ? [`--base=${base}`] : [];
  tasks.push(["design", "node", ["scripts/check-design.ts", ...ratchetArgs]]);
  tasks.push(["invariants", "node", ["scripts/check-invariants.ts", ...ratchetArgs]]);
  addWorkspaceTask(tasks, plan, {
    name: "tests",
    script: opts.all ? "test:all" : "test",
    workspaces: plan.testWorkspaces,
  });
  if (plan.runScriptsTests) {
    const tests = scriptTestFiles();
    if (tests.length > 0) tasks.push(["tests/scripts", "node", ["--test", ...tests]]);
  }
  return tasks;
}

const GIT_HOOK_ENV_KEYS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"] as const;

function taskEnv(name: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: "0", NODE_COMPILE_CACHE: COMPILE_CACHE };
  if (name === "tests" || name === "tests/scripts") {
    for (const key of GIT_HOOK_ENV_KEYS) delete env[key];
  }
  return env;
}

function runTask([name, command, args]: Task): Promise<Result> {
  const start = performance.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, env: taskEnv(name) });
    let output = "";
    child.stdout.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr.on("data", (d: Buffer) => (output += d.toString()));
    child.on("close", (code) => {
      resolve({ name, ok: code === 0, ms: performance.now() - start, output });
    });
  });
}

function formatScopeHeader(plan: ScopePlan): string {
  if (plan.fullScope) return `scope: ${plan.reason}`;
  const ws = plan.typecheckWorkspaces.map((w) => w.dir);
  const wsSummary = ws.length > 0 ? `${String(ws.length)} workspace(s) (${ws.join(", ")})` : "0 workspaces";
  return `scope: ${String(plan.changedFiles.length)} file(s) [${plan.reason}] -> ${wsSummary}`;
}

function reportResults(results: readonly Result[]): { ok: boolean; summary: string[] } {
  for (const r of results.filter((x) => !x.ok)) console.log(`\n---- ${r.name} ----\n${r.output.trim()}`);
  const summary = results.map((r) => `${r.ok ? "ok  " : "FAIL"}  ${r.name.padEnd(13)} ${(r.ms / 1000).toFixed(1)}s`);
  console.log("");
  for (const line of summary) console.log(line);
  return { ok: results.every((r) => r.ok), summary };
}

async function main(): Promise<number> {
  const opts = parseArgs(process.argv.slice(2));
  const workspaces = loadWorkspaces(ROOT);
  const { files, reason, base } = detectChangedFiles(ROOT, opts.since, opts.staged);
  if (opts.staged && files.length === 0) {
    console.log("scope: 0 staged files");
    return 0;
  }
  const plan = planCheckScope({
    workspaces,
    changedFiles: files,
    fileExists: (rel) => existsSync(join(ROOT, rel)),
    forceAll: opts.all,
    reason,
  });

  const fingerprint = computeCheckFingerprint(ROOT, plan.changedFiles, opts.staged, base);
  const cached = opts.noCache ? null : readCheckCache(CHECK_CACHE);
  console.log(formatScopeHeader(plan));
  if (base) console.log(`design and invariant baseline: ${base}`);
  if (cached && isCacheSatisfied(cached, fingerprint, opts.all)) {
    console.log("cached (unchanged since last passing check)");
    for (const line of cached.summary) console.log(line);
    return 0;
  }

  const { ok, summary } = reportResults(await Promise.all(buildTasks(plan, opts, base).map(runTask)));
  if (ok) writeCheckCache(CHECK_CACHE, { key: fingerprint, full: opts.all, summary });
  return ok ? 0 : 1;
}

process.exitCode = await main();
