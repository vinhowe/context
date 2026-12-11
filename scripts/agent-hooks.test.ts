import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shouldSkipStopCheck } from "./agent-stop-check.ts";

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
