#!/usr/bin/env node
// Agent Stop gate for both Antigravity (.agents/hooks.json) and Claude Code (.claude/settings.json).
// Skips immediately when the working tree is clean (committed work was already gated by pre-commit);
// otherwise runs changed-scoped + cached `node scripts/check.ts` so no turn ends with broken checks.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hasDirtyWorkingTree } from "./check-scope.ts";

interface StopHookInput {
  stop_hook_active?: boolean;
  hookEventName?: string;
  continuationActive?: boolean;
  terminationReason?: string;
  fullyIdle?: boolean;
}

const ROOT = join(import.meta.dirname, "..");
const COMPILE_CACHE = join(ROOT, "node_modules/.cache/node-compile");
const MAX_REASON_CHARS = 3500;

export function shouldSkipStopCheck(input: StopHookInput, isAntigravity: boolean): boolean {
  if (!isAntigravity) return Boolean(input.stop_hook_active);
  if (input.continuationActive || input.fullyIdle === false) return true;
  return Boolean(input.terminationReason && input.terminationReason !== "NO_TOOL_CALL");
}

export function trimFailureOutput(raw: string): string {
  const text = raw.trim();
  if (text.length <= MAX_REASON_CHARS) return text;
  // A recursive run may print several passing packages before the actionable diagnostic.
  const diagnostic = text.search(/\b(?:FAIL\s|AssertionError:|error TS\d+:)|✖ /);
  const start = diagnostic < 0 ? 0 : Math.max(0, diagnostic - 240);
  const excerpt = text.slice(start, start + MAX_REASON_CHARS);
  return `${start > 0 ? "…\n" : ""}${excerpt}\n(truncated, run \`pnpm check\` to see full output)`;
}

function runChangedCheck(): { ok: boolean; output: string } {
  const res = spawnSync(process.execPath, [join(ROOT, "scripts/check.ts")], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, FORCE_COLOR: "0", NODE_COMPILE_CACHE: COMPILE_CACHE },
    maxBuffer: 16 << 20,
  });
  return {
    ok: res.status === 0,
    output: `${res.stdout}\n${res.stderr}`.trim(),
  };
}

function main(): number {
  const input = JSON.parse(readFileSync(0, "utf8") || "{}") as StopHookInput;
  const isAntigravity = typeof input.hookEventName === "string";
  if (shouldSkipStopCheck(input, isAntigravity) || !hasDirtyWorkingTree(ROOT)) {
    if (isAntigravity) console.log("{}");
    return 0;
  }
  const { ok, output } = runChangedCheck();
  if (ok) {
    if (isAntigravity) console.log("{}");
    return 0;
  }
  const reason = `Uncommitted changes failed \`pnpm check\`:\n\n${trimFailureOutput(output)}`;
  if (isAntigravity) {
    console.log(JSON.stringify({ decision: "continue", reason }));
    return 0;
  }
  console.error(reason);
  return 2;
}

if (process.argv[1] === import.meta.filename) process.exitCode = main();
