// Claude Desktop (`claude-code-sessions`) + Claude Code `.jsonl` transcript reader.
// Streams large `.jsonl` files (up to hundreds of MB) line-by-line so SQLite import stays fast.
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import {
  isScratchpadPath,
  normalizeWorkspaceRoot,
  type NativeImportedMessage,
  type NativeImportThreadSpec,
} from "./t3-import-types.ts";

const CLAUDE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";
const LOCAL_CMD_PREFIX =
  /^<(?:local-command-caveat|command-name|command-message|local-command-stdout|system-reminder)\b/u;
const SYSTEM_REMINDER_BLOCK = /<system-reminder>[\s\S]*?<\/system-reminder>/gu;

export interface ClaudeDesktopSessionRecord {
  readonly sessionId: string;
  readonly cliSessionId: string;
  readonly title: string;
  readonly cwd: string;
  readonly originCwd: string;
  readonly sshHost: string | null;
  readonly model: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly isArchived: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function trimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function msToIso(value: unknown, fallback: string): string {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return new Date(value).toISOString();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return fallback;
}

function extractSshHost(raw: unknown): string | null {
  const ssh = asRecord(raw);
  return trimmedString(ssh?.sshHost) ?? trimmedString(ssh?.host);
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(readFileSync(filePath, "utf8")));
  } catch {
    return null;
  }
}

function pickDesktopTimestamps(j: Record<string, unknown>): { readonly createdAt: string; readonly updatedAt: string } {
  const createdAt = msToIso(j.createdAt, new Date().toISOString());
  const lastActivity = j.lastActivityAt ?? j.lastTurnEdgeAt ?? j.updatedAt;
  return { createdAt, updatedAt: msToIso(lastActivity, createdAt) };
}

function parseDesktopSessionRecord(j: Record<string, unknown>): ClaudeDesktopSessionRecord | null {
  const cliSessionId = trimmedString(j.cliSessionId);
  const cwd = trimmedString(j.cwd);
  const originCwd = trimmedString(j.originCwd) ?? cwd;
  if (!cliSessionId || !CLAUDE_UUID_PATTERN.test(cliSessionId) || !originCwd) return null;
  const { createdAt, updatedAt } = pickDesktopTimestamps(j);
  return {
    sessionId: trimmedString(j.sessionId) ?? cliSessionId,
    cliSessionId,
    title: trimmedString(j.title) ?? "Untitled Claude chat",
    cwd: cwd ?? originCwd,
    originCwd,
    sshHost: extractSshHost(j.sshConfig),
    model: trimmedString(j.model) ?? DEFAULT_CLAUDE_MODEL,
    createdAt,
    updatedAt,
    isArchived: j.isArchived === true,
  };
}

function parseDesktopSessionFile(filePath: string): ClaudeDesktopSessionRecord | null {
  const j = readJsonObject(filePath);
  return j ? parseDesktopSessionRecord(j) : null;
}

function collectSessionJsonPaths(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectSessionJsonPaths(full, out);
    else if (entry.name.startsWith("local_") && entry.name.endsWith(".json")) out.push(full);
  }
}

/** Reads all Claude Desktop `claude-code-sessions/local_*.json` metadata records on macOS. */
export function readClaudeDesktopSessions(claudeAppSupportDir: string): ClaudeDesktopSessionRecord[] {
  const files: string[] = [];
  collectSessionJsonPaths(join(claudeAppSupportDir, "claude-code-sessions"), files);
  return files.map(parseDesktopSessionFile).filter((rec): rec is ClaudeDesktopSessionRecord => rec !== null);
}

/** Encodes a cwd path the way Claude Code names directories under `~/.claude/projects/`. */
export function encodeClaudeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9-]/gu, "-");
}

function expandTilde(pathStr: string, home: string): string {
  if (pathStr === "~") return home;
  return pathStr.startsWith("~/") ? join(home, pathStr.slice(2)) : pathStr;
}

/** Builds a fast `cliSessionId -> .jsonl path` index across one or more Claude `projects/` dirs. */
function indexClaudeJsonlFiles(configDirs: readonly string[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const dir of configDirs) {
    const projectsDir = join(dir, "projects");
    if (!existsSync(projectsDir)) continue;
    for (const proj of readdirSync(projectsDir, { withFileTypes: true })) {
      if (!proj.isDirectory()) continue;
      const projPath = join(projectsDir, proj.name);
      for (const file of readdirSync(projPath, { withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
        const id = file.name.slice(0, -6);
        if (!index.has(id)) index.set(id, join(projPath, file.name));
      }
    }
  }
  return index;
}

function cleanTextBlock(raw: string): string {
  return raw.replace(SYSTEM_REMINDER_BLOCK, "").trim();
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return cleanTextBlock(content);
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    const rec = asRecord(block);
    const rawText = rec?.type === "text" ? trimmedString(rec.text) : null;
    const text = rawText ? cleanTextBlock(rawText) : "";
    if (text) parts.push(text);
  }
  return parts.join("\n\n").trim();
}

function parseJsonLine(line: string): Record<string, unknown> | null {
  if (!line || (!line.includes('"user"') && !line.includes('"assistant"'))) return null;
  try {
    return asRecord(JSON.parse(line));
  } catch {
    return null;
  }
}

function extractVisibleMessage(
  message: Record<string, unknown>,
): { readonly role: "user" | "assistant"; readonly text: string } | null {
  if (message.model === "<synthetic>") return null;
  const role = message.role === "user" || message.role === "assistant" ? message.role : null;
  if (!role) return null;
  const text = extractTextFromContent(message.content);
  if (!text || (role === "user" && LOCAL_CMD_PREFIX.test(text))) return null;
  return { role, text };
}

export function parseClaudeJsonlLine(line: string): NativeImportedMessage | null {
  const rec = parseJsonLine(line);
  if (!rec || rec.isMeta === true || rec.isSidechain === true) return null;
  if (rec.type !== "user" && rec.type !== "assistant") return null;
  const message = asRecord(rec.message);
  if (!message) return null;
  const extracted = extractVisibleMessage(message);
  return extracted ? { ...extracted, createdAt: msToIso(rec.timestamp, new Date().toISOString()) } : null;
}

/** Streams a Claude Code `.jsonl` transcript file and extracts clean visible user/assistant messages. */
async function parseClaudeJsonlFile(filePath: string): Promise<NativeImportedMessage[]> {
  const messages: NativeImportedMessage[] = [];
  const rl = createInterface({ input: createReadStream(filePath, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    const msg = parseClaudeJsonlLine(line.trim());
    if (msg) messages.push(msg);
  }
  return messages;
}

function resolveGitBranch(cwd: string): string | null {
  if (!existsSync(cwd)) return null;
  try {
    const branch = execFileSync("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    return branch && branch !== "HEAD" ? branch : null;
  } catch {
    return null;
  }
}

export interface ClaudeBuildOptions {
  readonly hosts: readonly string[];
  readonly only: readonly string[];
  readonly claudeConfigDirs?: readonly string[] | undefined;
  readonly homeDir?: string | undefined;
}

function shouldIncludeRecord(rec: ClaudeDesktopSessionRecord, options: ClaudeBuildOptions): boolean {
  if (rec.isArchived) return false;
  if (options.hosts.length > 0 && !options.hosts.includes(rec.sshHost ?? "local")) return false;
  if (options.only.length === 0) return true;
  const lowerTitle = rec.title.toLowerCase();
  const lowerId = rec.cliSessionId.toLowerCase();
  return options.only.some((needle) => {
    const q = needle.toLowerCase();
    return lowerId.startsWith(q) || lowerTitle.includes(q);
  });
}

function findTranscriptPath(
  cliSessionId: string,
  cwd: string,
  configDirs: readonly string[],
  index: ReadonlyMap<string, string>,
): string | null {
  const encoded = encodeClaudeProjectDir(cwd);
  for (const dir of configDirs) {
    const direct = join(dir, "projects", encoded, `${cliSessionId}.jsonl`);
    if (existsSync(direct)) return direct;
  }
  return index.get(cliSessionId) ?? null;
}

interface BuildContext {
  readonly home: string;
  readonly configDirs: readonly string[];
  readonly jsonlIndex: ReadonlyMap<string, string>;
}

async function buildSingleClaudeSpec(
  rec: ClaudeDesktopSessionRecord,
  ctx: BuildContext,
): Promise<{ readonly spec: NativeImportThreadSpec | null; readonly missingTranscript: boolean }> {
  const originCwd = normalizeWorkspaceRoot(expandTilde(rec.originCwd, ctx.home));
  const cwd = normalizeWorkspaceRoot(expandTilde(rec.cwd, ctx.home));
  if (isScratchpadPath(originCwd) || isScratchpadPath(cwd) || !existsSync(originCwd)) {
    return { spec: null, missingTranscript: false };
  }
  const transcriptPath = findTranscriptPath(rec.cliSessionId, cwd, ctx.configDirs, ctx.jsonlIndex);
  if (!transcriptPath) return { spec: null, missingTranscript: true };
  const messages = await parseClaudeJsonlFile(transcriptPath);
  if (messages.length === 0) return { spec: null, missingTranscript: false };

  const worktreePath = cwd !== originCwd && existsSync(cwd) ? cwd : null;
  const lastMsg = messages.at(-1);
  return {
    missingTranscript: false,
    spec: {
      driver: "claudeAgent",
      providerInstanceId: "claudeAgent",
      nativeSessionId: rec.cliSessionId,
      workspaceRoot: originCwd,
      title: rec.title,
      model: rec.model,
      branch: resolveGitBranch(worktreePath ?? originCwd),
      worktreePath,
      createdAt: rec.createdAt,
      updatedAt: lastMsg ? lastMsg.createdAt : rec.updatedAt,
      pinnedAt: null,
      messages,
    },
  };
}

/** Builds native-resumable T3 specs for active, non-scratchpad Claude Desktop sessions on this host. */
export async function buildClaudeMigrationSpecs(
  records: readonly ClaudeDesktopSessionRecord[],
  options: ClaudeBuildOptions,
): Promise<{ readonly specs: NativeImportThreadSpec[]; readonly skippedMissingTranscript: number }> {
  const home = options.homeDir ?? homedir();
  const rawDirs = options.claudeConfigDirs ?? [
    ...(process.env.CLAUDE_CONFIG_DIR ? [process.env.CLAUDE_CONFIG_DIR] : []),
    join(home, ".claude"),
  ];
  const configDirs = [...new Set(rawDirs)];
  const ctx: BuildContext = { home, configDirs, jsonlIndex: indexClaudeJsonlFiles(configDirs) };
  const specs: NativeImportThreadSpec[] = [];
  let skippedMissingTranscript = 0;

  for (const rec of records) {
    if (!shouldIncludeRecord(rec, options)) continue;
    const built = await buildSingleClaudeSpec(rec, ctx);
    if (built.missingTranscript) skippedMissingTranscript += 1;
    else if (built.spec) specs.push(built.spec);
  }
  return { specs, skippedMissingTranscript };
}
