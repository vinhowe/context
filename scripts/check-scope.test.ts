import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { mkDiskTempDir } from "./disk-tmp.ts";
import { expandAffectedWorkspaces, isCacheSatisfied, planCheckScope, type WorkspaceInfo } from "./check-scope.ts";

const WORKSPACES: WorkspaceInfo[] = [
  {
    dir: "apps/canvas-web",
    name: "@context/canvas-web",
    hasTypecheck: true,
    hasTest: true,
    workspaceDeps: ["@context/ui"],
  },
  {
    dir: "apps/sidebar",
    name: "@context/sidebar",
    hasTypecheck: true,
    hasTest: true,
    workspaceDeps: ["@context/agents", "@context/canvas-web", "@context/issues"],
  },
  { dir: "hub", name: "@context/hub", hasTypecheck: true, hasTest: true, workspaceDeps: ["@context/issues"] },
  {
    dir: "packages/agents",
    name: "@context/agents",
    hasTypecheck: true,
    hasTest: true,
    workspaceDeps: ["@context/issues", "@context/ui"],
  },
  { dir: "packages/issues", name: "@context/issues", hasTypecheck: true, hasTest: true, workspaceDeps: [] },
  { dir: "packages/ui", name: "@context/ui", hasTypecheck: true, hasTest: false, workspaceDeps: [] },
];

void describe("expandAffectedWorkspaces", () => {
  void it("scopes a leaf app edit to only that app", () => {
    const hit = expandAffectedWorkspaces(WORKSPACES, ["apps/sidebar/src/main/index.ts"]);
    assert.deepEqual(
      hit.map((w) => w.dir),
      ["apps/sidebar"],
    );
  });

  void it("expands a shared package edit to transitive workspace:* dependents", () => {
    const hit = expandAffectedWorkspaces(WORKSPACES, ["packages/ui/src/Button.svelte"]);
    assert.deepEqual(
      hit.map((w) => w.dir),
      ["apps/canvas-web", "apps/sidebar", "packages/agents", "packages/ui"],
    );
  });
});

void describe("planCheckScope", () => {
  void it("plans minimal checks for a scripts-only edit", () => {
    const plan = planCheckScope({
      workspaces: WORKSPACES,
      changedFiles: ["scripts/check.ts"],
      fileExists: () => true,
      forceAll: false,
      reason: "working tree vs HEAD",
    });
    assert.equal(plan.fullScope, false);
    assert.deepEqual(plan.typecheckWorkspaces, []);
    assert.deepEqual(plan.testWorkspaces, []);
    assert.equal(plan.runScriptsTypecheck, true);
    assert.equal(plan.runScriptsTests, true);
    assert.deepEqual(plan.tsLintFiles, ["scripts/check.ts"]);
    assert.deepEqual(plan.svelteLintFiles, []);
    assert.deepEqual(plan.formatFiles, ["scripts/check.ts"]);
    assert.equal(plan.runKnip, true);
  });

  void it("routes .svelte and .svelte.ts to eslint and plain .ts to oxlint", () => {
    const plan = planCheckScope({
      workspaces: WORKSPACES,
      changedFiles: [
        "apps/sidebar/src/renderer/src/App.svelte",
        "apps/sidebar/src/renderer/src/lib/ui.svelte.ts",
        "apps/sidebar/src/main/index.ts",
      ],
      fileExists: () => true,
      forceAll: false,
      reason: "working tree vs HEAD",
    });
    assert.deepEqual(plan.tsLintFiles, ["apps/sidebar/src/main/index.ts"]);
    assert.deepEqual(plan.svelteLintFiles, [
      "apps/sidebar/src/renderer/src/App.svelte",
      "apps/sidebar/src/renderer/src/lib/ui.svelte.ts",
    ]);
  });

  void it("skips typecheck, lint, tests, and knip for a docs-only edit", () => {
    const plan = planCheckScope({
      workspaces: WORKSPACES,
      changedFiles: ["AGENTS.md"],
      fileExists: () => true,
      forceAll: false,
      reason: "working tree vs HEAD",
    });
    assert.equal(plan.fullScope, false);
    assert.deepEqual(plan.typecheckWorkspaces, []);
    assert.deepEqual(plan.testWorkspaces, []);
    assert.equal(plan.runScriptsTypecheck, false);
    assert.deepEqual(plan.tsLintFiles, []);
    assert.deepEqual(plan.svelteLintFiles, []);
    assert.deepEqual(plan.formatFiles, ["AGENTS.md"]);
    assert.equal(plan.runKnip, false);
  });

  void it("escalates to fullScope on root config edits or --all", () => {
    const fromConfig = planCheckScope({
      workspaces: WORKSPACES,
      changedFiles: ["eslint.config.ts"],
      fileExists: () => true,
      forceAll: false,
      reason: "working tree vs HEAD",
    });
    assert.equal(fromConfig.fullScope, true);
    assert.equal(fromConfig.typecheckWorkspaces.length, WORKSPACES.length);
    assert.equal(fromConfig.testWorkspaces.length, WORKSPACES.length - 1);

    const fromFlag = planCheckScope({
      workspaces: WORKSPACES,
      changedFiles: ["AGENTS.md"],
      fileExists: () => true,
      forceAll: true,
      reason: "working tree vs HEAD",
    });
    assert.equal(fromFlag.fullScope, true);
  });

  void it("excludes deleted files from eslint/prettier while keeping workspace typecheck and knip", () => {
    const plan = planCheckScope({
      workspaces: WORKSPACES,
      changedFiles: ["apps/sidebar/src/shared/old.ts"],
      fileExists: () => false,
      forceAll: false,
      reason: "working tree vs HEAD",
    });
    assert.deepEqual(plan.tsLintFiles, []);
    assert.deepEqual(plan.svelteLintFiles, []);
    assert.deepEqual(plan.formatFiles, []);
    assert.deepEqual(
      plan.typecheckWorkspaces.map((w) => w.dir),
      ["apps/sidebar"],
    );
    assert.equal(plan.runKnip, true);
  });
});

void describe("isCacheSatisfied", () => {
  void it("reuses full pass for scoped checks, but never reuses scoped pass for --all", () => {
    const fullPass = { key: "abc", full: true, summary: ["ok  types  1.0s"] };
    const scopedPass = { key: "abc", full: false, summary: ["ok  lint  0.5s"] };
    assert.equal(isCacheSatisfied(fullPass, "abc", false), true);
    assert.equal(isCacheSatisfied(fullPass, "abc", true), true);
    assert.equal(isCacheSatisfied(scopedPass, "abc", false), true);
    assert.equal(isCacheSatisfied(scopedPass, "abc", true), false);
    assert.equal(isCacheSatisfied(fullPass, "def", false), false);
  });
});

void it("checks committed violations on a clean branch and rejects invalid baselines", (t) => {
  const { dir, cleanup } = mkDiskTempDir("check-branch-");
  t.after(cleanup);
  cpSync(import.meta.dirname, join(dir, "scripts"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-qm",
      "fixture",
    );
  };
  const check = (...args: string[]) =>
    spawnSync(process.execPath, ["scripts/check.ts", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  commit();
  const sources = join(dir, "apps/canvas-ipad/Sources");
  mkdirSync(sources, { recursive: true });
  const file = join(sources, "Example.swift");
  writeFileSync(file, 'Text("Save changes")\ncmdBuf.waitUntilCompleted()\n');
  commit();
  assert.equal(git("status", "--porcelain"), "");
  const preview = check("--plan", "--since", "HEAD~1");
  assert.equal(preview.status, 0);
  assert.match(preview.stdout, /Example\.swift/);
  assert.match(preview.stdout, /Selected checks\s+design\s+invariants/);
  assert.equal(existsSync(join(dir, "node_modules")), false);
  const result = check("--since", "HEAD~1");
  assert.match(result.stdout, /design\/no-hardcoded-copy/);
  assert.match(result.stdout, /invariant\/no-main-thread-metal-wait/);
  assert.equal(result.status, 1);
  assert.equal(result.stdout.match(/---- design ----/g)?.length, 1);
  assert.equal(result.stdout.match(/---- invariants ----/g)?.length, 1);
  assert.match(result.stdout, /FAIL +design .*\nFAIL +invariants /);
  assert.equal(check().status, 1);
  writeFileSync(file, "// fixed locally\n");
  assert.equal(check("--since", "HEAD~1").status, 0);
  assert.match(check("--since", "HEAD~1", "--plan").stdout, /passing cache entry/);
  assert.match(check("--since", "HEAD~1").stdout, /cached/);
  assert.doesNotMatch(check("--since", "HEAD").stdout, /cached/);
  assert.equal(check("--since", "missing-ref").status, 1);
  assert.equal(check("--since").status, 1);
});

void it("previews workspace consumers and separate verification without running tools or resetting caches", (t) => {
  const { dir, cleanup } = mkDiskTempDir("check-preview-");
  t.after(cleanup);
  cpSync(import.meta.dirname, join(dir, "scripts"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
  git("init", "-q");
  for (const ws of WORKSPACES) {
    mkdirSync(join(dir, ws.dir), { recursive: true });
    writeFileSync(
      join(dir, ws.dir, "package.json"),
      JSON.stringify({
        name: ws.name,
        scripts: { typecheck: "tsgo", test: ws.hasTest ? "vitest" : undefined },
        dependencies: Object.fromEntries(ws.workspaceDeps.map((name) => [name, "workspace:*"])),
      }),
    );
  }
  git("add", "apps", "packages", "hub");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-qm",
    "workspace",
  );
  const cache = join(dir, "node_modules/.cache");
  mkdirSync(join(cache, "knip"), { recursive: true });
  writeFileSync(join(cache, "knip/fingerprint"), "old");
  writeFileSync(join(cache, "prettier"), "legacy");
  mkdirSync(join(dir, "packages/ui/src/icons"), { recursive: true });
  writeFileSync(join(dir, "packages/ui/src/icons/data.ts"), "");
  git("add", "packages/ui/src/icons/data.ts");
  const output = execFileSync(process.execPath, ["scripts/check.ts", "--plan", "--staged"], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.match(output, /types .*apps\/canvas-web, apps\/sidebar, packages\/agents, packages\/ui/);
  assert.match(output, /tests .*apps\/canvas-web, apps\/sidebar, packages\/agents\n/);
  assert.match(output, /knip:prod/);
  assert.match(output, /node --test scripts\/export-canvas-icons.test.ts scripts\/export-ipad-icons.test.ts/);
  assert.equal(readFileSync(join(cache, "knip/fingerprint"), "utf8"), "old");
  assert.equal(readFileSync(join(cache, "prettier"), "utf8"), "legacy");
  assert.equal(existsSync(join(cache, "knip-prod")), false);
  assert.equal(existsSync(join(cache, "check-state.json")), false);
});
