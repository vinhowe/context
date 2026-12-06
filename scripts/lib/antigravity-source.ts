// Reads Antigravity conversations (conversation_summaries.db, optional live ConversationService
// metadata, and brain transcripts) and resolves each chat's git worktree/branch to a T3 project.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { normalizeIsoTimestamp, parseAntigravityTranscript, type T3ImportThreadSpec } from "./antigravity-migrate.ts";

export interface SummaryRow {
  readonly conversation_id: string;
  readonly title: string;
  readonly workspace_uris: string;
  readonly last_modified_time: string;
}

export interface LiveConversationMeta {
  readonly title?: string;
  readonly archived: boolean;
  readonly pinned: boolean;
  readonly running: boolean;
  readonly createTime?: string;
  readonly updateTime?: string;
}

export interface T3ProjectRow {
  readonly project_id: string;
  readonly title: string;
  readonly workspace_root: string;
}

export interface MigrationFilterOptions {
  readonly agyHome: string;
  readonly only: readonly string[];
  readonly includeArchived: boolean;
  readonly includeRunning: boolean;
  readonly includeReasoning: boolean;
  readonly provider: string;
  readonly model: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function parseLiveItem(item: unknown): readonly [string, LiveConversationMeta] | null {
  const c = asRecord(item);
  if (typeof c.id !== "string") return null;
  const ann = asRecord(c.annotations);
  const meta = asRecord(c.metadata);
  const state = asRecord(c.state);
  const title = typeof ann.title === "string" && ann.title.trim() ? ann.title.trim() : undefined;
  return [
    c.id,
    {
      ...(title ? { title } : {}),
      archived: ann.archived === true,
      pinned: ann.pinned === true,
      running: state.runState === "RUN_STATE_RUNNING",
      ...(typeof meta.createTime === "string" ? { createTime: meta.createTime } : {}),
      ...(typeof state.updateTime === "string" ? { updateTime: state.updateTime } : {}),
    },
  ];
}

async function fetchLivePage(
  addr: string,
  csrf: string,
  pageToken: string | undefined,
): Promise<{ readonly items: unknown[]; readonly nextPageToken?: string } | null> {
  const body = JSON.stringify({ pageSize: 100, includeArchived: true, ...(pageToken ? { pageToken } : {}) });
  const res = await fetch(`http://${addr}/product.v1.ConversationService/ListConversations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Connect-Protocol-Version": "1", "x-antigravity-csrf-token": csrf },
    body,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) return null;
  const rec = asRecord(await res.json());
  const items = Array.isArray(rec.conversations) ? rec.conversations : [];
  const next = typeof rec.nextPageToken === "string" && rec.nextPageToken ? rec.nextPageToken : undefined;
  return { items, ...(next ? { nextPageToken: next } : {}) };
}

export async function fetchLiveConversations(): Promise<Map<string, LiveConversationMeta>> {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS?.trim();
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim();
  const map = new Map<string, LiveConversationMeta>();
  if (!addr || !csrf) return map;
  try {
    let pageToken: string | undefined;
    do {
      const page = await fetchLivePage(addr, csrf, pageToken);
      if (!page) break;
      for (const item of page.items) {
        const entry = parseLiveItem(item);
        if (entry) map.set(entry[0], entry[1]);
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
  } catch {
    // Offline or no language server: fall back cleanly to conversation_summaries.db.
  }
  return map;
}

function parseSummaryRow(row: unknown): SummaryRow | null {
  const r = asRecord(row);
  if (
    typeof r.conversation_id !== "string" ||
    typeof r.title !== "string" ||
    typeof r.workspace_uris !== "string" ||
    typeof r.last_modified_time !== "string"
  ) {
    return null;
  }
  return {
    conversation_id: r.conversation_id,
    title: r.title,
    workspace_uris: r.workspace_uris,
    last_modified_time: r.last_modified_time,
  };
}

export function readSummaryRows(agyHome: string): SummaryRow[] {
  const db = new DatabaseSync(join(agyHome, "conversation_summaries.db"), { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT conversation_id, title, workspace_uris, last_modified_time
         FROM conversation_summaries
         WHERE parent_conversation_id = ''
         ORDER BY last_modified_time DESC`,
      )
      .all();
    return rows.map(parseSummaryRow).filter((r): r is SummaryRow => r !== null);
  } finally {
    db.close();
  }
}

function parseFirstWorkspacePath(urisJson: string): string | null {
  try {
    const parsed: unknown = JSON.parse(urisJson);
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string") return null;
    return parsed[0].startsWith("file://") ? fileURLToPath(parsed[0]) : parsed[0];
  } catch {
    return null;
  }
}

function gitOut(cwd: string, args: readonly string[]): string | null {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

function resolveWorkspaceTarget(
  workspacePath: string | null,
  projects: readonly T3ProjectRow[],
): { readonly projectId: string; readonly branch: string | null; readonly worktreePath: string | null } | null {
  const fallback = projects.find((p) => p.title !== "No project") ?? projects[0];
  if (!workspacePath || !existsSync(workspacePath)) {
    return fallback ? { projectId: fallback.project_id, branch: null, worktreePath: null } : null;
  }
  const commonDir = gitOut(workspacePath, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const mainRoot = commonDir ? dirname(commonDir) : workspacePath;
  const matched =
    projects.find((p) => resolve(p.workspace_root) === resolve(mainRoot)) ??
    projects.find((p) => resolve(p.workspace_root) === resolve(workspacePath)) ??
    fallback;
  if (!matched) return null;
  const branch = gitOut(workspacePath, ["branch", "--show-current"]);
  const isLinkedWorktree = resolve(workspacePath) !== resolve(matched.workspace_root);
  return { projectId: matched.project_id, branch, worktreePath: isLinkedWorktree ? resolve(workspacePath) : null };
}

function loadTranscriptText(agyHome: string, conversationId: string): string | null {
  const logsDir = join(agyHome, "brain", conversationId, ".system_generated", "logs");
  for (const name of ["transcript_full.jsonl", "transcript.jsonl"]) {
    const file = join(logsDir, name);
    if (existsSync(file)) return readFileSync(file, "utf8");
  }
  return null;
}

function matchesOnlyFilter(row: SummaryRow, title: string, filters: readonly string[]): boolean {
  if (filters.length === 0) return true;
  const lowerTitle = title.toLowerCase();
  return filters.some((f) => {
    const q = f.trim().toLowerCase();
    return q.length > 0 && (row.conversation_id.toLowerCase().startsWith(q) || lowerTitle.includes(q));
  });
}

const EMPTY_LIVE: LiveConversationMeta = { archived: false, pinned: false, running: false };

function skipReasonFor(opts: MigrationFilterOptions, meta: LiveConversationMeta, tag: string): string | null {
  if (meta.archived && !opts.includeArchived && opts.only.length === 0) return `archived: ${tag}`;
  if (meta.running && !opts.includeRunning) return `running: ${tag}`;
  return null;
}

function resolveTimestamps(
  meta: LiveConversationMeta,
  row: SummaryRow,
  messages: readonly { readonly createdAt: string }[],
): { readonly createdAt: string; readonly updatedAt: string } {
  const firstAt = messages[0]?.createdAt;
  const lastAt = messages.at(-1)?.createdAt;
  return {
    createdAt: normalizeIsoTimestamp(meta.createTime, firstAt),
    updatedAt: normalizeIsoTimestamp(meta.updateTime ?? row.last_modified_time, lastAt),
  };
}

function buildOneSpec(
  opts: MigrationFilterOptions,
  row: SummaryRow,
  live: LiveConversationMeta | undefined,
  projects: readonly T3ProjectRow[],
): { readonly spec?: T3ImportThreadSpec; readonly skip?: string } {
  const meta = live ?? EMPTY_LIVE;
  const title = meta.title ?? row.title;
  const tag = `${title} (${row.conversation_id.slice(0, 8)})`;
  const skipReason = skipReasonFor(opts, meta, tag);
  if (skipReason) return { skip: skipReason };

  const jsonl = loadTranscriptText(opts.agyHome, row.conversation_id);
  if (!jsonl) return { skip: `no-transcript: ${tag}` };
  const messages = parseAntigravityTranscript(jsonl, { includeReasoning: opts.includeReasoning });
  if (messages.length === 0) return { skip: `empty: ${tag}` };

  const target = resolveWorkspaceTarget(parseFirstWorkspacePath(row.workspace_uris), projects);
  if (!target) return { skip: `no-project: ${tag}` };

  const { createdAt, updatedAt } = resolveTimestamps(meta, row, messages);
  return {
    spec: {
      conversationId: row.conversation_id,
      projectId: target.projectId,
      title,
      providerInstanceId: opts.provider,
      model: opts.model,
      branch: target.branch,
      worktreePath: target.worktreePath,
      createdAt,
      updatedAt,
      archivedAt: meta.archived ? updatedAt : null,
      pinnedAt: meta.pinned ? updatedAt : null,
      messages,
    },
  };
}

export function buildMigrationSpecs(
  opts: MigrationFilterOptions,
  summaries: readonly SummaryRow[],
  liveMap: ReadonlyMap<string, LiveConversationMeta>,
  projects: readonly T3ProjectRow[],
): { readonly specs: T3ImportThreadSpec[]; readonly skipped: string[] } {
  const specs: T3ImportThreadSpec[] = [];
  const skipped: string[] = [];
  for (const row of summaries) {
    const live = liveMap.get(row.conversation_id);
    if (!matchesOnlyFilter(row, live?.title ?? row.title, opts.only)) continue;
    const built = buildOneSpec(opts, row, live, projects);
    if (built.spec) specs.push(built.spec);
    else if (built.skip) skipped.push(built.skip);
  }
  return { specs, skipped };
}
