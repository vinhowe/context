// Agent hook adapter for check-size.ts: handles both Claude Code (stderr + exit 2)
// and Antigravity (stdout JSON `{"decision":"continue","reason":...}` on Stop).
import { readFileSync } from "node:fs";

interface HookInput {
  tool_input?: { file_path?: string };
  stop_hook_active?: boolean;
  hookEventName?: string;
  continuationActive?: boolean;
  terminationReason?: string;
}

type CheckFiles<T> = (args: string[]) => Promise<readonly T[]>;
type FormatFiles<T> = (found: readonly T[]) => string;

function shouldSkipAntigravity(kind: string, input: HookInput): boolean {
  if (kind !== "stop") return false;
  if (input.continuationActive) return true;
  return Boolean(input.terminationReason && input.terminationReason !== "NO_TOOL_CALL");
}

async function runAntigravityHook<T>(
  kind: string,
  input: HookInput,
  checkFiles: CheckFiles<T>,
  formatFiles: FormatFiles<T>,
): Promise<number> {
  const found = shouldSkipAntigravity(kind, input) ? [] : await checkFiles([]);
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
