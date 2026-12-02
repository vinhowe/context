import assert from "node:assert/strict";
import { describe, it } from "node:test";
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
