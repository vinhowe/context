import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { IssueStore } from "../packages/issues/src/index.ts";
import { mkDiskTempDir } from "./disk-tmp.ts";
import { shouldSkipStopCheck, trimFailureOutput } from "./agent-stop-check.ts";

void describe("shouldSkipStopCheck", () => {
  void it("guards Antigravity against continuation loops and non-normal terminations", () => {
    assert.equal(shouldSkipStopCheck({ hookEventName: "Stop", terminationReason: "NO_TOOL_CALL" }, true), false);
    assert.equal(
      shouldSkipStopCheck({ hookEventName: "Stop", fullyIdle: false, terminationReason: "NO_TOOL_CALL" }, true),
      true,
    );
    assert.equal(
      shouldSkipStopCheck({ hookEventName: "Stop", continuationActive: true, terminationReason: "NO_TOOL_CALL" }, true),
      true,
    );
    assert.equal(shouldSkipStopCheck({ hookEventName: "Stop", terminationReason: "USER_CANCELED" }, true), true);
    assert.equal(shouldSkipStopCheck({ hookEventName: "Stop", terminationReason: "ERROR" }, true), true);
  });

  void it("guards Claude Code against stop hook recursion", () => {
    assert.equal(shouldSkipStopCheck({}, false), false);
    assert.equal(shouldSkipStopCheck({ stop_hook_active: false }, false), false);
    assert.equal(shouldSkipStopCheck({ stop_hook_active: true }, false), true);
  });
});

void describe("trimFailureOutput", () => {
  void it("keeps the failing assertion after verbose output from passing workspaces", () => {
    const failure = "apps/sidebar test:all: FAIL src/example.test.ts\nAssertionError: missing input";
    assert.equal(trimFailureOutput(failure), failure);
    const excerpt = trimFailureOutput("passed\n".repeat(900) + failure + "\ndetails".repeat(900));
    assert.ok(excerpt.includes(failure));
    assert.ok(excerpt.length < 3600);
  });

  void it("surfaces TypeScript errors and keeps the beginning of unfamiliar diagnostics", () => {
    const output = "package passed\n".repeat(800);
    const diagnostic = "packages/issues typecheck: src/example.ts(2,1): error TS2304: Cannot find name";
    assert.ok(trimFailureOutput(output + diagnostic).includes(diagnostic));
    assert.ok(trimFailureOutput("Unexpected exit\n" + output).startsWith("Unexpected exit"));
  });
});

void it("suggests a populated issue queue and deduplicates prompts without storing their text", (t) => {
  const { dir, cleanup } = mkDiskTempDir("issue-hook-");
  t.after(cleanup);
  const store = new IssueStore(join(dir, "issues"));
  const issue = { issueId: "ctx-abc123", actor: "test", device: "fixture" };
  const run = (input: Record<string, string>) =>
    execFileSync(process.execPath, [join(import.meta.dirname, "agent-feedback-context.ts")], {
      cwd: dir,
      env: { ...process.env, HOME: dir, CONTEXT_ISSUES_DIR: store.dir },
      input: JSON.stringify(input),
      encoding: "utf8",
    }).trim();
  assert.equal(run({}), "");
  store.append([{ ...issue, at: "2026-11-26T10:00:00Z", opId: "create", type: "create", title: "example" }]);
  assert.match(run({}), /pnpm issue ready/);
  store.append([{ ...issue, at: "2026-11-26T10:01:00Z", opId: "verify", type: "update", status: "verify" }]);
  assert.match(run({}), /pnpm issue vq/);
  const prompt = { hookEventName: "PreInvocation", conversationId: "example", lastUserInput: "private example prompt" };
  assert.match(run(prompt), /pnpm issue vq/);
  assert.equal(run(prompt), "{}");
  assert.match(run({ ...prompt, lastUserInput: "new prompt" }), /pnpm issue vq/);
  const cache = join(dir, ".cache/note-agent/issue-hooks");
  const entries = readdirSync(cache);
  assert.equal(entries.length, 1);
  assert.match(readFileSync(join(cache, entries[0]!), "utf8"), /^[a-f0-9]{64}$/);
});
