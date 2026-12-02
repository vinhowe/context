// Agent hook adapter for check-size.ts: handles both Claude Code (stderr + exit 2 on
// PostToolUse/Stop) and Antigravity (PostToolUse records edited paths, PostInvocation injects
// immediate size feedback for those paths, Stop returns `{"decision":"continue","reason":...}`).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

interface HookInput {
  conversationId?: string;
  tool_input?: { file_path?: string };
  toolCall?: { args?: { Path?: string; TargetFile?: string; path?: string } };
  stop_hook_active?: boolean;
  hookEventName?: string;
  continuationActive?: boolean;
  terminationReason?: string;
}

type CheckFiles<T> = (args: string[]) => Promise<readonly T[]>;
type FormatFiles<T> = (found: readonly T[]) => string;

const ROOT = join(import.meta.dirname, "..");
const EDIT_CACHE_DIR = join(ROOT, "node_modules/.cache/agent-edits");

function editQueueFile(conversationId?: string): string {
  const safeId = (conversationId ?? "default").replace(/[^a-zA-Z0-9._-]/g, "_");
  return join(EDIT_CACHE_DIR, `${safeId}.json`);
}

function readQueuedPaths(file: string): string[] {
  if (!existsSync(file)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
  } catch {
    return [];
  }
}

function recordEditedPath(input: HookInput): void {
  const args = input.toolCall?.args;
  const target = args?.Path ?? args?.TargetFile ?? args?.path;
  if (!target) return;
  const file = editQueueFile(input.conversationId);
  const paths = new Set(readQueuedPaths(file));
  paths.add(target);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify([...paths])}\n`);
}

function consumeEditedPaths(input: HookInput): string[] {
  const file = editQueueFile(input.conversationId);
  const paths = readQueuedPaths(file);
  rmSync(file, { force: true });
  return paths;
}

function shouldSkipAntigravityStop(input: HookInput): boolean {
  if (input.continuationActive) return true;
  return Boolean(input.terminationReason && input.terminationReason !== "NO_TOOL_CALL");
}

async function runAntigravityHook<T>(
  kind: string,
  input: HookInput,
  checkFiles: CheckFiles<T>,
  formatFiles: FormatFiles<T>,
): Promise<number> {
  if (kind === "record-edit") {
    recordEditedPath(input);
    console.log("{}");
    return 0;
  }
  if (kind === "post-invocation") {
    const paths = consumeEditedPaths(input);
    const found = paths.length ? await checkFiles(paths) : [];
    const out = found.length
      ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: formatFiles(found) } }] })
      : "{}";
    console.log(out);
    return 0;
  }
  const found = kind === "stop" && shouldSkipAntigravityStop(input) ? [] : await checkFiles([]);
  const out = found.length ? JSON.stringify({ decision: "continue", reason: formatFiles(found) }) : "{}";
  console.log(out);
  return 0;
}

async function runClaudeHook<T>(
  kind: string,
  input: HookInput,
  checkFiles: CheckFiles<T>,
  formatFiles: FormatFiles<T>,
): Promise<number> {
  if (kind === "stop" && input.stop_hook_active) return 0;
  const file = input.tool_input?.file_path;
  const found = kind === "edit" ? (file ? await checkFiles([file]) : []) : await checkFiles([]);
  if (!found.length) return 0;
  console.error(formatFiles(found));
  return 2;
}

export async function runSizeHook<T>(
  kind: string,
  checkFiles: CheckFiles<T>,
  formatFiles: FormatFiles<T>,
): Promise<number> {
  const input = JSON.parse(readFileSync(0, "utf8") || "{}") as HookInput;
  if (typeof input.hookEventName === "string") return runAntigravityHook(kind, input, checkFiles, formatFiles);
  return runClaudeHook(kind, input, checkFiles, formatFiles);
}
