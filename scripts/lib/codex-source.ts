// Codex Desktop (`state_5.sqlite` + `thread_history_1.sqlite` + `.codex-global-state.sqlite`) reader.
// Filters strictly to active Codex Desktop threads (`source = 'vscode'`, `archived = 0`, no subagents/CLI/scratchpads).
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

import {
  isScratchpadPath,
  normalizeWorkspaceRoot,
  sanitizeThreadTitle,
  type NativeImportedMessage,
  type NativeImportThreadSpec,
} from "./t3-import-types.ts";

const DEFAULT_CODEX_MODEL = "gpt-6-astra";

interface CodexThreadRow {
  readonly id: string;
  readonly source: string;
  readonly rollout_path: string | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly created_at_ms: number | null;
  readonly updated_at_ms: number | null;
  readonly cwd: string;
  readonly title: string | null;
  readonly name: string | null;
  readonly git_branch: string | null;
  readonly model: string | null;
  readonly is_pinned: number | null;
  readonly originator: string | null;
}

interface CodexHistoryItemRow {
  readonly item_type: string;
  readonly created_at_ms: number | null;
  readonly item_json: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function epochToIso(ms: number | null | undefined, secFallback: number): string {
  const millis = typeof ms === "number" && ms > 0 ? ms : secFallback * 1000;
  return Number.isFinite(millis) && millis > 0 ? new Date(millis).toISOString() : new Date().toISOString();
}

/** Reads `pinned-thread-ids` from macOS Codex Desktop's `.codex-global-state.sqlite`, if present. */
export function readCodexGlobalPinnedIds(codexHome: string): string[] {
  const dbPath = join(codexHome, ".codex-global-state.sqlite");
  if (!existsSync(dbPath)) return [];
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'pinned-thread-ids'").get() as
      { value?: string } | undefined;
    if (!row?.value) return [];
    const parsed: unknown = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  } finally {
    db.close();
  }
}

const TAB_ROUTE_PREFIX = "thread-tab-routes-v1:";

function addTabRouteIds(db: DatabaseSync, ids: Set<string>): void {
  const rows = db.prepare("SELECT key FROM settings WHERE key LIKE 'thread-tab-routes-v1:%'").all() as {
    key?: string;
  }[];
  for (const row of rows) {
    const id = row.key?.slice(TAB_ROUTE_PREFIX.length).trim();
    if (id) ids.add(id);
  }
}

function addProjectAssignmentIds(db: DatabaseSync, ids: Set<string>): void {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'thread-project-assignments'").get() as
    { value?: string } | undefined;
  const parsed = row?.value ? asRecord(JSON.parse(row.value)) : null;
  if (!parsed) return;
  for (const id of Object.keys(parsed)) ids.add(id);
}

/**
 * Reads thread IDs explicitly opened, assigned, or pinned in macOS Codex Desktop's
 * `.codex-global-state.sqlite`, so CLI-started threads continued in Codex Desktop are included.
 */
export function readCodexDesktopReferencedIds(codexHome: string): string[] {
  const dbPath = join(codexHome, ".codex-global-state.sqlite");
  if (!existsSync(dbPath)) return [];
  const ids = new Set<string>(readCodexGlobalPinnedIds(codexHome));
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    addTabRouteIds(db, ids);
    addProjectAssignmentIds(db, ids);
  } catch {
    // Ignore malformed optional settings entries.
  } finally {
    db.close();
  }
  return [...ids];
}

function extractCodexContentText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    const rec = asRecord(item);
    const text = rec && typeof rec.text === "string" ? rec.text.trim() : "";
    if (text) parts.push(text);
  }
  return parts.join("\n\n").trim();
}

export function parseCodexHistoryItem(row: CodexHistoryItemRow, fallbackIso: string): NativeImportedMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.item_json);
  } catch {
    return null;
  }
  const rec = asRecord(parsed);
  if (!rec) return null;
  const createdAt =
    typeof row.created_at_ms === "number" && row.created_at_ms > 0
      ? new Date(row.created_at_ms).toISOString()
      : fallbackIso;
  if (row.item_type === "userMessage") {
    const text = extractCodexContentText(rec.content);
    return text ? { role: "user", text, createdAt } : null;
  }
  if (row.item_type === "agentMessage") {
    const text = typeof rec.text === "string" ? rec.text.trim() : extractCodexContentText(rec.content);
    return text ? { role: "assistant", text, createdAt } : null;
  }
  return null;
}

function readMessagesFromHistoryDb(
  historyDb: DatabaseSync | null,
  threadId: string,
  fallbackIso: string,
): NativeImportedMessage[] {
  if (!historyDb) return [];
  const rows = historyDb
    .prepare(
      `SELECT item_type, created_at_ms, item_json
       FROM thread_items
       WHERE thread_id = ? AND item_type IN ('userMessage', 'agentMessage')
       ORDER BY rollout_ordinal ASC`,
    )
    .all(threadId) as unknown as CodexHistoryItemRow[];
  return rows
    .map((row) => parseCodexHistoryItem(row, fallbackIso))
    .filter((msg): msg is NativeImportedMessage => msg !== null);
}

function parseJsonRecord(line: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(line));
  } catch {
    return null;
  }
}

function rolloutRole(type: unknown): "user" | "assistant" | null {
  if (type === "user_message") return "user";
  return type === "agent_message" ? "assistant" : null;
}

function extractRolloutMessage(
  payload: Record<string, unknown>,
): { readonly role: "user" | "assistant"; readonly text: string } | null {
  const role = rolloutRole(payload.type);
  const text = typeof payload.message === "string" ? payload.message.trim() : "";
  return role && text ? { role, text } : null;
}

function parseRolloutLine(line: string, fallbackIso: string): NativeImportedMessage | null {
  if (!line.includes("user_message") && !line.includes("agent_message")) return null;
  const rec = parseJsonRecord(line);
  if (rec?.type !== "event_msg") return null;
  const payload = asRecord(rec.payload);
  const msg = payload ? extractRolloutMessage(payload) : null;
  if (!msg) return null;
  return { ...msg, createdAt: typeof rec.timestamp === "string" ? rec.timestamp : fallbackIso };
}

async function readMessagesFromRolloutFile(
  filePath: string | null,
  fallbackIso: string,
): Promise<NativeImportedMessage[]> {
  if (!filePath || !existsSync(filePath)) return [];
  const messages: NativeImportedMessage[] = [];
  const rl = createInterface({ input: createReadStream(filePath, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    const msg = parseRolloutLine(line, fallbackIso);
    if (msg) messages.push(msg);
  }
  return messages;
}

/** Resolves the real repo root when `cwd` is a Codex worktree under `~/.codex/worktrees/...`. */
function resolveCodexWorkspace(cwd: string): { readonly workspaceRoot: string; readonly worktreePath: string | null } {
  const normalized = normalizeWorkspaceRoot(cwd);
  if (!normalized.includes("/.codex/worktrees/") || !existsSync(normalized)) {
    return { workspaceRoot: normalized, worktreePath: null };
  }
  try {
    const commonDir = execFileSync("git", ["-C", normalized, "rev-parse", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    const resolvedGitDir = resolve(normalized, commonDir);
    const repoRoot = normalizeWorkspaceRoot(dirname(resolvedGitDir));
    if (repoRoot && repoRoot !== normalized && existsSync(repoRoot)) {
      return { workspaceRoot: repoRoot, worktreePath: normalized };
    }
  } catch {
    // Fall back to treating the worktree path as its own workspace root.
  }
  return { workspaceRoot: normalized, worktreePath: null };
}

export interface CodexBuildOptions {
  readonly codexHome?: string | undefined;
  readonly only: readonly string[];
  readonly pinnedThreadIds?: ReadonlySet<string> | undefined;
  readonly desktopReferencedIds?: ReadonlySet<string> | undefined;
}

function matchesCodexOnly(row: CodexThreadRow, title: string, only: readonly string[]): boolean {
  if (only.length === 0) return true;
  const lowerTitle = title.toLowerCase();
  const lowerId = row.id.toLowerCase();
  return only.some((needle) => {
    const q = needle.toLowerCase();
    return lowerId.startsWith(q) || lowerTitle.includes(q);
  });
}

export function isCodexDesktopCandidate(
  row: Pick<CodexThreadRow, "id" | "source" | "originator" | "cwd">,
  desktopReferencedIds: ReadonlySet<string>,
): boolean {
  if (row.originator === "T3 Code" || isScratchpadPath(row.cwd)) return false;
  if (row.source === "vscode") return true;
  return row.source === "cli" && desktopReferencedIds.has(row.id);
}

function selectActiveCodexRows(stateDb: DatabaseSync): CodexThreadRow[] {
  const cols = new Set(
    (stateDb.prepare("PRAGMA table_info(threads)").all() as { name?: string }[]).map((c) => c.name ?? ""),
  );
  const opt = (col: string): string => (cols.has(col) ? col : `NULL AS ${col}`);
  const sql = `SELECT id, source, rollout_path, created_at, updated_at, ${opt("created_at_ms")}, ${opt("updated_at_ms")},
                      cwd, title, ${opt("name")}, git_branch, ${opt("model")}, ${opt("is_pinned")}, ${opt("originator")}
               FROM threads
               WHERE archived = 0 AND source IN ('vscode', 'cli')
               ORDER BY updated_at DESC`;
  return stateDb.prepare(sql).all() as unknown as CodexThreadRow[];
}

interface CodexSpecContext {
  readonly historyDb: DatabaseSync | null;
  readonly only: readonly string[];
  readonly pinnedIds: ReadonlySet<string>;
  readonly desktopReferencedIds: ReadonlySet<string>;
}

function nonEmpty(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function buildCodexSpecRecord(
  row: CodexThreadRow,
  title: string,
  messages: readonly NativeImportedMessage[],
  pinnedIds: ReadonlySet<string>,
): NativeImportThreadSpec {
  const createdAt = epochToIso(row.created_at_ms, row.created_at);
  const updatedAt = epochToIso(row.updated_at_ms, row.updated_at);
  const { workspaceRoot, worktreePath } = resolveCodexWorkspace(row.cwd);
  const pinned = row.is_pinned === 1 || pinnedIds.has(row.id);
  const lastMsg = messages.at(-1);
  return {
    driver: "codex",
    providerInstanceId: "codex",
    nativeSessionId: row.id,
    workspaceRoot,
    title,
    model: nonEmpty(row.model) ?? DEFAULT_CODEX_MODEL,
    branch: nonEmpty(row.git_branch),
    worktreePath,
    createdAt,
    updatedAt: lastMsg ? lastMsg.createdAt : updatedAt,
    pinnedAt: pinned ? updatedAt : null,
    messages,
  };
}

async function buildSingleCodexSpec(
  row: CodexThreadRow,
  ctx: CodexSpecContext,
): Promise<NativeImportThreadSpec | null> {
  if (!isCodexDesktopCandidate(row, ctx.desktopReferencedIds) || !existsSync(row.cwd)) return null;
  const title = sanitizeThreadTitle(
    nonEmpty(row.name) ?? nonEmpty(row.title) ?? "Untitled Codex chat",
    "Untitled Codex chat",
  );
  if (!matchesCodexOnly(row, title, ctx.only)) return null;

  const createdAt = epochToIso(row.created_at_ms, row.created_at);
  const historyMsgs = readMessagesFromHistoryDb(ctx.historyDb, row.id, createdAt);
  const messages =
    historyMsgs.length > 0 ? historyMsgs : await readMessagesFromRolloutFile(row.rollout_path, createdAt);
  if (messages.length === 0) return null;
  return buildCodexSpecRecord(row, title, messages, ctx.pinnedIds);
}

/** Builds native-resumable T3 specs for active, non-scratchpad Codex Desktop threads on this host. */
export async function buildCodexMigrationSpecs(options: CodexBuildOptions): Promise<NativeImportThreadSpec[]> {
  const codexHome = options.codexHome ?? join(homedir(), ".codex");
  const statePath = join(codexHome, "state_5.sqlite");
  if (!existsSync(statePath)) return [];

  const stateDb = new DatabaseSync(statePath, { readOnly: true });
  const historyPath = join(codexHome, "thread_history_1.sqlite");
  const historyDb = existsSync(historyPath) ? new DatabaseSync(historyPath, { readOnly: true }) : null;
  const ctx: CodexSpecContext = {
    historyDb,
    only: options.only,
    pinnedIds: options.pinnedThreadIds ?? new Set(readCodexGlobalPinnedIds(codexHome)),
    desktopReferencedIds: options.desktopReferencedIds ?? new Set(readCodexDesktopReferencedIds(codexHome)),
  };

  try {
    const specs: NativeImportThreadSpec[] = [];
    for (const row of selectActiveCodexRows(stateDb)) {
      const spec = await buildSingleCodexSpec(row, ctx);
      if (spec) specs.push(spec);
    }
    return specs;
  } finally {
    stateDb.close();
    historyDb?.close();
  }
}
