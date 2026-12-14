#!/usr/bin/env node
// Quiet issue-queue context hook for Claude Code (UserPromptSubmit -> stdout line)
// and Antigravity (PreInvocation/SessionStart -> JSON injectSteps).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { IssueStore, listIssues, readyIssues, resolveIssuesDir, verifyQueue } from "../packages/issues/src/index.ts";

function readPayload(): Record<string, unknown> {
  if (process.stdin.isTTY) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(0, "utf8").trim() || "{}");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function emit(isAgy: boolean, msg: string): void {
  if (isAgy) console.log(msg ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: msg } }] }) : "{}");
  else if (msg) console.log(msg);
}

function readyBreakdown(ready: readonly { readonly app?: string | undefined }[]): string {
  const counts = new Map<string, number>();
  for (const i of ready) {
    const app = i.app !== undefined && i.app.length > 0 ? i.app : "repo";
    counts.set(app, (counts.get(app) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([app, n]) => `${String(n)} ${app}`)
    .join(", ");
}

function formatSummary(cwd: string): string {
  const dir = resolveIssuesDir(cwd);
  if (!existsSync(join(dir, "ops.jsonl"))) return "";
  const issues = new IssueStore(dir).project();
  const ready = readyIssues(issues);
  const active = listIssues(issues, { status: "in_progress" });
  const verify = verifyQueue(issues);
  const parts: string[] = [];
  if (ready.length) parts.push(`${String(ready.length)} ready (${readyBreakdown(ready)})`);
  if (active.length) parts.push(`${String(active.length)} in progress`);
  if (verify.length) parts.push(`${String(verify.length)} awaiting verify`);
  const command = ready.length ? "ready" : active.length ? "list --status in_progress" : "vq";
  return parts.length ? `[issues] ${parts.join(", ")} (pnpm issue ${command})` : "";
}

function dedupeAgyTurn(payload: Record<string, unknown>, msg: string): boolean {
  if (payload.hookEventName !== "PreInvocation") return false;
  if (typeof payload.conversationId !== "string" || !payload.conversationId) return false;
  const cache = join(homedir(), ".cache/note-agent/issue-hooks");
  const key = createHash("sha256").update(payload.conversationId).digest("hex");
  const cachePath = join(cache, key);
  const turn = typeof payload.lastUserInput === "string" ? payload.lastUserInput : "";
  // A repeated prompt with a new queue state still needs fresh context.
  const digest = createHash("sha256")
    .update(JSON.stringify([turn, msg]))
    .digest("hex");
  try {
    if (readFileSync(cachePath, "utf8") === digest) return true;
  } catch {
    // Missing or unreadable cache.
  }
  try {
    mkdirSync(cache, { recursive: true, mode: 0o700 });
    writeFileSync(cachePath, digest, { mode: 0o600 });
  } catch {
    // Ignore cache write errors.
  }
  return false;
}

try {
  const payload = readPayload();
  const isAgy = "hookEventName" in payload;
  const rawCwd = typeof payload.cwd === "string" && existsSync(payload.cwd) ? payload.cwd : process.cwd();
  const msg = formatSummary(rawCwd);
  emit(isAgy, msg && isAgy && dedupeAgyTurn(payload, msg) ? "" : msg);
} catch {
  // Never block agent hooks on unexpected errors.
}
