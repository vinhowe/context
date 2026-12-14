// `pnpm check`: changed-scoped and cached by default; pass `--all` for a full monorepo run,
// `--no-cache` to bypass the passing-run cache, `--staged` for pre-commit checks, or `--since <ref>`
// to diff against a ref. Add --plan to preview that selection without running checks. Both `.githooks/pre-commit` and `.githooks/pre-push` run it. The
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
import { clearLegacyPrettierCache } from "./prepare-worktree.ts";

const ROOT = join(import.meta.dirname, "..");
const CACHE_ROOT = join(ROOT, "node_modules/.cache");
const COMPILE_CACHE = join(CACHE_ROOT, "node-compile");
const CHECK_CACHE = join(CACHE_ROOT, "check-state.json");
const KNIP_CACHE = join(CACHE_ROOT, "knip");
const KNIP_PROD_CACHE = join(CACHE_ROOT, "knip-prod");
const WORKSPACE_CONCURRENCY = String(Math.max(2, Math.min(4, Math.floor(availableParallelism() / 2))));

type Task = [name: string, command: string, args: string[]];

interface CliOpts {
  readonly plan: boolean;
  readonly all: boolean;
  readonly noCache: boolean;
  readonly staged: boolean;
  readonly since: string | null;
}

interface Result {
  readonly name: string;
  readonly ok: boolean;
  readonly ms: number;
}

function parseArgs(argv: readonly string[]): CliOpts {
  const sinceIdx = argv.indexOf("--since");
  const since = sinceIdx >= 0 ? (argv[sinceIdx + 1] ?? null) : null;
  if (sinceIdx >= 0 && (!since || since.startsWith("-"))) throw new Error("--since needs a Git ref");
  if (since && argv.includes("--staged")) throw new Error("--since and --staged select different baselines");
  return {
    plan: argv.includes("--plan"),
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

// Silent recursive pnpm hides the failed assertion along with passing output.
// runTask already captures output and only failing tasks are printed.
const WORKSPACE_ARGS = ["--reporter=append-only", `--workspace-concurrency=${WORKSPACE_CONCURRENCY}`];

function buildFilterArgs(names: readonly string[], script: string): string[] {
  const filters = names.flatMap((n) => ["--filter", n]);
  return [...WORKSPACE_ARGS, ...filters, "run", script];
}

function addKnipTasks(tasks: Task[]): void {
  const args = ["exec", "knip", "--no-progress", "--no-config-hints"];
  tasks.push(["knip", "pnpm", args]);
  tasks.push(["knip:prod", "pnpm", [...args, "--production", "--include", "files,dependencies,unlisted"]]);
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
      ["exec", "prettier", "--check", "--log-level", "warn", "--cache", ...plan.formatFiles],
    ]);
  }
}

function addWorkspaceTask(
  tasks: Task[],
  plan: ScopePlan,
  spec: { readonly name: string; readonly script: string; readonly workspaces: readonly { readonly name: string }[] },
): void {
  if (plan.fullScope) {
    tasks.push([spec.name, "pnpm", [...WORKSPACE_ARGS, "-r", spec.script]]);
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
  // Cache invalidation belongs to execution. Planning must leave existing caches alone.
  const cache = name === "knip" ? KNIP_CACHE : name === "knip:prod" ? KNIP_PROD_CACHE : null;
  if (cache && syncKnipCache(ROOT, cache)) args.push("--cache", "--cache-location", cache);
  const start = performance.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, env: taskEnv(name) });
    let output = "";
    child.stdout.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr.on("data", (d: Buffer) => (output += d.toString()));
    child.on("error", (error) => (output += error.message));
    child.on("close", (code, signal) => {
      if (code !== 0) {
        const reason = signal ? `Stopped by ${signal}` : `Exited with code ${String(code)}`;
        console.log(`\n---- ${name} ----\n${output.trim() || reason}`);
      }
      resolve({ name, ok: code === 0, ms: performance.now() - start });
    });
  });
}

function formatScopeHeader(plan: ScopePlan): string {
  if (plan.fullScope) return `scope: ${plan.reason}`;
  const ws = plan.typecheckWorkspaces.map((w) => w.dir);
  const wsSummary = ws.length > 0 ? `${String(ws.length)} workspace(s) (${ws.join(", ")})` : "0 workspaces";
  return `scope: ${String(plan.changedFiles.length)} file(s) [${plan.reason}] -> ${wsSummary}`;
}

function printPlan(plan: ScopePlan, tasks: readonly Task[], cacheHit: boolean): void {
  console.log(cacheHit ? "Preview only. A passing cache entry covers these checks." : "Preview only. No checks run.");
  console.log(`Changed files (${String(plan.changedFiles.length)})`);
  for (const file of plan.changedFiles) console.log(`  ${file}`);
  console.log("Selected checks");
  for (const [name, , args] of tasks) {
    const targets = name === "types" ? plan.typecheckWorkspaces : name === "tests" ? plan.testWorkspaces : null;
    const detail = targets ? ` (${args.at(-1)}): ${targets.map((ws) => ws.dir).join(", ")}` : "";
    console.log(`  ${name}${detail}`);
  }
  const changed = (pattern: RegExp) => plan.changedFiles.some((file) => pattern.test(file));
  const extra: string[] = [];
  if (changed(/(?:\.rs$|(?:^|\/)(?:Cargo\.(?:toml|lock)|(?:clippy|rustfmt|rust-toolchain)\.toml)$)/))
    extra.push("just check-rust");
  if (!plan.runScriptsTests) {
    if (changed(/^crates\/canvas-client\/(bindings|dtos)\.json$/))
      extra.push("node scripts/gen-canvas-bindings.ts --check");
    if (changed(/^packages\/ui\/src\/icons\//))
      extra.push("node --test scripts/export-canvas-icons.test.ts scripts/export-ipad-icons.test.ts");
    if (changed(/^(copy\/catalog\.toml|packages\/ui-theme\/theme\.css)$/))
      extra.push("node --test scripts/export-ipad-tokens.test.ts");
  }
  if (changed(/^apps\/sidebar\/(src\/(renderer|shared|preload)|tests\/behavior)\//)) extra.push("pnpm test:behavior");
  if (!plan.fullScope && changed(/^(vendor\/t3code|packages\/agents\/t3-release\.json)$/))
    extra.push("pnpm --filter @context/agents --filter @context/sidebar run test:all");
  if (extra.length) console.log("Separate verification (outside pnpm check)\n  " + extra.join("\n  "));
}

function reportResults(results: readonly Result[]): { ok: boolean; summary: string[] } {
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
  if (base) console.log(`design and invariant baseline: ${base} (${reason})`);
  const cacheHit = isCacheSatisfied(cached, fingerprint, opts.all);
  if (opts.plan) {
    printPlan(plan, buildTasks(plan, opts, base), cacheHit);
    return 0;
  }
  if (cached && cacheHit) {
    console.log("cached (unchanged since last passing check)");
    for (const line of cached.summary) console.log(line);
    return 0;
  }

  clearLegacyPrettierCache();
  const { ok, summary } = reportResults(await Promise.all(buildTasks(plan, opts, base).map(runTask)));
  if (ok) writeCheckCache(CHECK_CACHE, { key: fingerprint, full: opts.all, summary });
  return ok ? 0 : 1;
}

process.exitCode = await main();
