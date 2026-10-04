import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { createInterface } from "node:readline";
import type { RunEvent, TokenUsage } from "@note-agent/shared";
import { config } from "./config.js";
import { isRecord } from "./narrow.js";

export interface CodexRunOptions {
  /** Working root for the agent (vault dir, or repo root for NOTES.md edits). */
  workingDir: string;
  prompt: string;
  /** Resume this Codex thread instead of starting fresh (cache-friendly retry). */
  resumeThreadId?: string | null;
  images?: { name: string; dataBase64: string }[];
  /** Run id — registers the MCP tool bridge for this exec so tool calls are attributed. */
  runId?: string;
  onEvent: (event: RunEvent) => void;
  signal?: AbortSignal;
}

export interface CodexRunResult {
  threadId: string | null;
  usage: TokenUsage | null;
  summary: string | null; // last agent_message
  exitCode: number;
  /** Why the run failed, from Codex's own `turn.failed`/`error` events (falls back to stderr). */
  failure: string | null;
}

/** The fields of a `codex exec --json` event that this runner reads. Codex's own stream, so the
 *  shapes are trusted once a line parses to an object; which fields appear varies by `type`. */
interface CodexEvent {
  type: string;
  error?: { message?: string } | null;
  message?: string;
  thread_id?: string;
  usage?: {
    input_tokens?: number;
    cached_input_tokens?: number;
    output_tokens?: number;
    reasoning_output_tokens?: number;
  };
  item?: CodexItem | null;
}
interface CodexItem {
  type: string;
  id?: string;
  text?: string;
  command?: string[] | string;
  exit_code?: number;
  aggregated_output?: unknown;
  status?: string;
  changes?: { path: string }[];
}

function now(): string {
  return new Date().toISOString();
}

/**
 * Drive `codex exec [resume] --json` and normalize its JSONL event stream.
 * Sandbox mode / approval policy come from the isolated CODEX_HOME config.toml.
 */
export async function runCodex(opts: CodexRunOptions): Promise<CodexRunResult> {
  const { workingDir, prompt, resumeThreadId, onEvent, signal } = opts;

  // Stage any pasted images to temp files and attach with -i.
  let imageDir: string | null = null;
  const imageArgs: string[] = [];
  if (opts.images?.length) {
    imageDir = await mkdtemp(join(tmpdir(), "note-agent-img-"));
    for (const img of opts.images) {
      const p = join(imageDir, sanitize(img.name));
      await writeFile(p, Buffer.from(img.dataBase64, "base64"));
      imageArgs.push("-i", p);
    }
  }

  // `exec resume` doesn't accept -C; working dir comes from the process cwd (set below).
  const commonArgs = ["--json", "--skip-git-repo-check", ...mcpArgs(opts.runId), ...imageArgs];
  const args = resumeThreadId
    ? ["exec", "resume", resumeThreadId, ...commonArgs, prompt]
    : ["exec", ...commonArgs, "-C", workingDir, prompt];

  const child = spawn("codex", args, {
    cwd: workingDir,
    env: { ...process.env, CODEX_HOME: config.codexHome },
    stdio: ["ignore", "pipe", "pipe"],
  });

  signal?.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });

  let threadId: string | null = resumeThreadId ?? null;
  let usage: TokenUsage | null = null;
  let summary: string | null = null;
  let stderr = "";
  // Typed by assertion so the checks after `close` don't assume the callbacks never ran.
  let failure = null as string | null;
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));

  const rl = createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    const e = parseEvent(line);
    if (!e) return;
    switch (e.type) {
      case "turn.failed":
        // Authoritative reason; stderr usually only says "Reading additional input from stdin...".
        failure = e.error?.message ?? failure ?? "turn failed";
        break;
      case "error":
        // Interim errors; skip retry/transport chatter. turn.failed overrides this below.
        if (e.message && !/^(Reconnecting|Falling back)/.test(e.message)) failure = e.message;
        break;
      case "thread.started":
        if (e.thread_id) threadId = e.thread_id;
        break;
      case "turn.completed":
        if (e.usage) {
          usage = {
            inputTokens: e.usage.input_tokens ?? 0,
            cachedInputTokens: e.usage.cached_input_tokens ?? 0,
            outputTokens: e.usage.output_tokens ?? 0,
            reasoningOutputTokens: e.usage.reasoning_output_tokens ?? 0,
          };
        }
        break;
      case "item.started":
      case "item.completed": {
        const it = e.item;
        if (!it) break;
        const phase = e.type === "item.started" ? "started" : "completed";
        switch (it.type) {
          case "agent_message":
            if (phase === "completed" && it.text) {
              summary = it.text;
              onEvent({ at: now(), id: it.id, kind: "agent_message", text: it.text });
            }
            break;
          case "command_execution":
            onEvent({
              at: now(),
              id: it.id,
              phase,
              kind: "command",
              command: Array.isArray(it.command) ? it.command : splitCmd(it.command),
              exitCode: it.exit_code,
              output: truncate(it.aggregated_output, 4000),
              status: it.status,
            });
            break;
          case "file_change":
            if (phase === "completed") {
              onEvent({
                at: now(),
                id: it.id,
                kind: "file_change",
                paths: (it.changes ?? []).map((c) => relToVault(c.path, workingDir)),
                status: it.status,
              });
            }
            break;
          case "reasoning":
            if (phase === "completed" && it.text) {
              onEvent({ at: now(), id: it.id, kind: "reasoning", text: it.text });
            }
            break;
        }
        break;
      }
    }
  });

  const exitCode: number = await new Promise((resolve) => {
    // A spawn failure (e.g. codex not on PATH) emits 'error' with no 'close' to follow;
    // unhandled it would crash the whole server. Fail the run instead.
    child.on("error", (err) => {
      stderr = stderr || err.message;
      resolve(127);
    });
    child.on("close", (code) => resolve(code ?? 0));
  });

  if (imageDir) await rm(imageDir, { recursive: true, force: true });

  if (exitCode !== 0) {
    const reason = (failure ?? stderr).trim();
    if (reason) onEvent({ at: now(), kind: "info", text: `codex exited ${exitCode}: ${reason.slice(0, 500)}` });
    if (failure === null || failure === "") failure = reason || null;
  }

  return { threadId, usage, summary, exitCode, failure };
}

// Register the MCP tool bridge for this run (structured tool calls instead of markers).
// The sandbox override is required, not gratuitous: under read-only/workspace-write,
// `codex exec` auto-cancels every MCP tool call ("user cancelled MCP tool call") because
// exec has no stdin to answer the approval elicitation, so it reads EOF as a decline.
// Only danger-full-access lets the call through. See openai/codex#16685, #24135.
// Set it via `-c sandbox_mode=...` (not `-s`) because `exec resume` — used for follow-ups
// and retries — rejects `-s`. Acceptable here: a personal, trusted background agent whose
// approval_policy is already `never` and whose prompts we control.
function mcpArgs(runId: string | undefined): string[] {
  if (!runId) return [];
  return [
    "-c",
    `sandbox_mode="danger-full-access"`,
    "-c",
    `mcp_servers.noteagent.command=${JSON.stringify(config.mcpBridgeCommand)}`,
    "-c",
    `mcp_servers.noteagent.args=[${JSON.stringify(config.mcpBridgeScript)}]`,
    "-c",
    `mcp_servers.noteagent.env.RUN_ID=${JSON.stringify(runId)}`,
    "-c",
    `mcp_servers.noteagent.env.NOTE_AGENT_SERVER=${JSON.stringify(`ws://127.0.0.1:${config.port}`)}`,
    "-c",
    `mcp_servers.noteagent.env.NOTE_AGENT_WRAP_UP=${JSON.stringify(config.wrapUp ? "1" : "0")}`,
  ];
}

/** One stdout line as an event, or null for blank and non-JSON lines (banners). */
function parseEvent(line: string): CodexEvent | null {
  line = line.trim();
  if (!line) return null;
  let e: unknown;
  try {
    e = JSON.parse(line);
  } catch {
    return null; // non-JSON banner lines
  }
  return isCodexEvent(e) ? e : null;
}
const isCodexEvent = (e: unknown): e is CodexEvent => isRecord(e) && typeof e.type === "string";

function sanitize(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_") || "image";
}
function splitCmd(s: unknown): string[] {
  return typeof s === "string" ? s.split(/\s+/) : [];
}
function truncate(s: unknown, n: number): string | undefined {
  if (typeof s !== "string") return undefined;
  return s.length > n ? s.slice(0, n) + "\n…(truncated)" : s;
}
function relToVault(p: string, workingDir: string): string {
  const r = relative(workingDir, p);
  return r.startsWith("..") ? p : r;
}
