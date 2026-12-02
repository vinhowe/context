import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";
import { shouldSkipStopCheck } from "./agent-stop-check.ts";

const ROOT = join(import.meta.dirname, "..");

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

void describe("check-size Antigravity record-edit + post-invocation hooks", () => {
  void it("records an edited file on PostToolUse and drains it on PostInvocation", () => {
    const conversationId = `test-conv-${String(process.pid)}`;
    const recordOut = execFileSync(process.execPath, [join(ROOT, "scripts/check-size.ts"), "--hook=record-edit"], {
      cwd: ROOT,
      encoding: "utf8",
      input: JSON.stringify({
        conversationId,
        hookEventName: "PostToolUse",
        toolCall: { args: { Path: join(ROOT, "scripts/agent-stop-check.ts") } },
      }),
    }).trim();
    assert.equal(recordOut, "{}");

    const invokeOut = execFileSync(process.execPath, [join(ROOT, "scripts/check-size.ts"), "--hook=post-invocation"], {
      cwd: ROOT,
      encoding: "utf8",
      input: JSON.stringify({ conversationId, hookEventName: "PostInvocation" }),
    }).trim();
    assert.equal(invokeOut, "{}");

    // Second invocation with no new edits is a fast no-op.
    const secondOut = execFileSync(process.execPath, [join(ROOT, "scripts/check-size.ts"), "--hook=post-invocation"], {
      cwd: ROOT,
      encoding: "utf8",
      input: JSON.stringify({ conversationId, hookEventName: "PostInvocation" }),
    }).trim();
    assert.equal(secondOut, "{}");
  });
});
