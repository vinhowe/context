import assert from "node:assert/strict";
import { it } from "node:test";
import { trimFailureOutput } from "./agent-stop-check.ts";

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
