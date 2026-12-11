// Native-resume T3 orchestration-v2 SQLite writer for Claude Code (`claudeAgent`) and Codex (`codex`).
// Mirrors vendor/t3code's AgentSessionImporter so imported threads keep bounded scrollback in SQLite
// while natively resuming their live Claude `--resume` or Codex `thread/resume` session on the next turn.
import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  boundImportedMessages,
  buildAppThreadPayload,
  buildProviderThreadPayload,
  buildTruncatedNoticePayload,
  buildTurnItemPayload,
  deriveNativeProviderThreadId,
  deterministicProjectId,
  NATIVE_IMPORT_EVENT_PREFIX,
  nativeImportThreadId,
  normalizeWorkspaceRoot,
  type NativeImportedMessage,
  type NativeImportResult,
  type NativeImportThreadSpec,
} from "./t3-import-types.ts";

const IMPORT_EVENT_PREFIX = NATIVE_IMPORT_EVENT_PREFIX;

/** Returns `${driver}:${nativeId}` keys already owned by any non-deleted T3 thread. */
export function listOwnedNativeSessionKeys(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare(
      `SELECT json_extract(pt.payload_json, '$.nativeThreadRef.driver') AS driver,
              json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') AS nativeId
       FROM orchestration_v2_projection_provider_threads pt
       JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
       WHERE t.deleted_at IS NULL
         AND json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL`,
    )
    .all() as { driver?: string; nativeId?: string }[];
  const owned = new Set<string>();
  for (const row of rows) {
    if (row.driver && row.nativeId) owned.add(`${row.driver}:${row.nativeId}`);
  }
  return owned;
}

/** Finds or creates a T3 project row + `project.created` event for `workspaceRoot`. */
export function ensureT3Project(
  db: DatabaseSync,
  workspaceRootRaw: string,
  titleOverride?: string,
): { readonly projectId: string; readonly created: boolean } {
  const workspaceRoot = normalizeWorkspaceRoot(workspaceRootRaw);
  const rows = db
    .prepare("SELECT project_id, workspace_root FROM projection_projects WHERE deleted_at IS NULL")
    .all() as { project_id: string; workspace_root: string }[];
  for (const row of rows) {
    if (normalizeWorkspaceRoot(row.workspace_root) === workspaceRoot) {
      return { projectId: row.project_id, created: false };
    }
  }
  const projectId = deterministicProjectId(workspaceRoot);
  const trimmedOverride = titleOverride?.trim();
  const title =
    trimmedOverride && trimmedOverride.length > 0 ? trimmedOverride : basename(workspaceRoot) || workspaceRoot;
  const now = new Date().toISOString();
  const eventPayload = JSON.stringify({
    projectId,
    title,
    workspaceRoot,
    defaultModelSelection: null,
    faviconPath: null,
    projectIcon: null,
    scripts: [],
    createdAt: now,
    updatedAt: now,
  });
  db.prepare(
    `INSERT INTO orchestration_events (
      event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
      command_id, causation_event_id, correlation_id, actor_kind,
      payload_json, metadata_json, application_event_version
    ) VALUES (?, 'project', ?, 0, 'project.created', ?, NULL, NULL, NULL, 'server', ?, '{}', 2)`,
  ).run(`${IMPORT_EVENT_PREFIX}:project:${projectId}:created`, projectId, now, eventPayload);

  db.prepare(
    `INSERT INTO projection_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at,
      default_model_selection_json, default_thread_env_mode, favicon_path, auto_pull,
      project_icon_json, pinned_at, archived_at, has_custom_title, tracked_folders_json
    ) VALUES (?, ?, ?, '[]', ?, ?, NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, 0, '[]')`,
  ).run(projectId, title, workspaceRoot, now, now);

  return { projectId, created: true };
}

interface NativeImportStatements {
  readonly insertEvent: ReturnType<DatabaseSync["prepare"]>;
  readonly insertThread: ReturnType<DatabaseSync["prepare"]>;
  readonly insertProviderThread: ReturnType<DatabaseSync["prepare"]>;
  readonly upsertRuntime: ReturnType<DatabaseSync["prepare"]>;
  readonly insertMessage: ReturnType<DatabaseSync["prepare"]>;
  readonly insertTurnItem: ReturnType<DatabaseSync["prepare"]>;
  readonly insertPosition: ReturnType<DatabaseSync["prepare"]>;
  readonly upsertItemCount: ReturnType<DatabaseSync["prepare"]>;
}

function prepareStatements(db: DatabaseSync): NativeImportStatements {
  return {
    insertEvent: db.prepare(
      `INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
        command_id, causation_event_id, correlation_id, actor_kind,
        payload_json, metadata_json, application_event_version
      ) VALUES (?, 'thread', ?, ?, ?, ?, NULL, NULL, NULL, 'server', ?, ?, 2)`,
    ),
    insertThread: db.prepare(
      `INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, provider_instance_id,
        runtime_mode, interaction_mode, active_provider_thread_id,
        created_at, updated_at, archived_at, deleted_at, payload_json
      ) VALUES (?, ?, ?, ?, ?, 'full-access', 'default', ?, ?, ?, NULL, NULL, ?)`,
    ),
    insertProviderThread: db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_threads (
        provider_thread_id, thread_id, owner_node_id, provider, provider_session_id,
        status, first_run_ordinal, last_run_ordinal, updated_at, payload_json,
        driver, provider_instance_id
      ) VALUES (?, ?, NULL, ?, NULL, 'idle', NULL, NULL, ?, ?, ?, ?)`,
    ),
    upsertRuntime: db.prepare(
      `INSERT OR REPLACE INTO provider_session_runtime (
        thread_id, provider_name, adapter_key, runtime_mode, status,
        last_seen_at, resume_cursor_json, runtime_payload_json, provider_instance_id
      ) VALUES (?, ?, ?, 'full-access', 'stopped', ?, ?, ?, ?)`,
    ),
    insertMessage: db.prepare(
      `INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, run_id, node_id, role, streaming,
        created_at, updated_at, payload_json, search_text
      ) VALUES (?, ?, NULL, NULL, ?, 0, ?, ?, ?, ?)`,
    ),
    insertTurnItem: db.prepare(
      `INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
        parent_item_id, ordinal, type, status, updated_at, payload_json, inline_work_output
      ) VALUES (?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, 'completed', ?, ?, 0)`,
    ),
    insertPosition: db.prepare(
      `INSERT INTO orchestration_v2_turn_item_positions (thread_id, turn_item_id, ordinal)
       VALUES (?, ?, ?)`,
    ),
    upsertItemCount: db.prepare(
      `INSERT OR REPLACE INTO orchestration_v2_projection_thread_item_counts (thread_id, item_count)
       VALUES (?, ?)`,
    ),
  };
}

function deleteExistingImport(db: DatabaseSync, threadId: string): void {
  const tables = [
    "orchestration_v2_turn_item_positions",
    "orchestration_v2_projection_turn_items",
    "orchestration_v2_projection_messages",
    "orchestration_v2_projection_thread_item_counts",
    "orchestration_v2_projection_provider_threads",
    "provider_session_runtime",
    "orchestration_v2_projection_threads",
  ];
  for (const table of tables) db.prepare(`DELETE FROM ${table} WHERE thread_id = ?`).run(threadId);
  db.prepare("DELETE FROM orchestration_events WHERE aggregate_kind = 'thread' AND stream_id = ?").run(threadId);
}

function nextThreadStreamVersion(db: DatabaseSync, threadId: string): number {
  const row = db
    .prepare(
      "SELECT COALESCE(MAX(stream_version) + 1, 0) AS nextVersion FROM orchestration_events WHERE aggregate_kind = 'thread' AND stream_id = ?",
    )
    .get(threadId) as { nextVersion?: number } | undefined;
  return row?.nextVersion ?? 0;
}

function prepareExistingThread(
  db: DatabaseSync,
  threadId: string,
  replace: boolean,
): "none" | "replaced" | "skip-exists" | "skip-runs" {
  const existing = db
    .prepare("SELECT thread_id FROM orchestration_v2_projection_threads WHERE thread_id = ?")
    .get(threadId) as { thread_id?: string } | undefined;
  if (!existing) return "none";
  if (!replace) return "skip-exists";
  const runRow = db
    .prepare("SELECT COUNT(*) AS count FROM orchestration_v2_projection_runs WHERE thread_id = ?")
    .get(threadId) as { count?: number } | undefined;
  if ((runRow?.count ?? 0) > 0) return "skip-runs";
  deleteExistingImport(db, threadId);
  return "replaced";
}

interface WriteCursor {
  readonly threadId: string;
  readonly nextVersion: () => number;
}

function insertTruncatedNotice(
  stmts: NativeImportStatements,
  cursor: WriteCursor,
  at: string,
  omittedCount: number,
): void {
  const turnItemId = `${IMPORT_EVENT_PREFIX}:history-truncated:${cursor.threadId}`;
  const payloadJson = buildTruncatedNoticePayload(cursor.threadId, turnItemId, at, omittedCount);
  stmts.insertEvent.run(turnItemId, cursor.threadId, cursor.nextVersion(), "turn-item.updated", at, payloadJson, "{}");
  stmts.insertTurnItem.run(turnItemId, cursor.threadId, 0, "system_notice", at, payloadJson);
  stmts.insertPosition.run(cursor.threadId, turnItemId, 0);
}

function insertMessageRecords(
  stmts: NativeImportStatements,
  cursor: WriteCursor,
  index: number,
  msg: NativeImportedMessage,
): void {
  const { threadId, nextVersion } = cursor;
  const suffix = String(index).padStart(6, "0");
  const messageId = `${threadId}:${suffix}`;
  const turnItemId = `${IMPORT_EVENT_PREFIX}:turn-item:${threadId}:${suffix}`;
  const msgPayloadJson = JSON.stringify({
    createdBy: msg.role === "user" ? "user" : "agent",
    creationSource: "server",
    id: messageId,
    threadId,
    runId: null,
    nodeId: null,
    role: msg.role,
    text: msg.text,
    attachments: [],
    streaming: false,
    createdAt: msg.createdAt,
    updatedAt: msg.createdAt,
  });
  stmts.insertEvent.run(
    `${IMPORT_EVENT_PREFIX}:message:${threadId}:${suffix}`,
    threadId,
    nextVersion(),
    "message.updated",
    msg.createdAt,
    msgPayloadJson,
    "{}",
  );
  stmts.insertMessage.run(messageId, threadId, msg.role, msg.createdAt, msg.createdAt, msgPayloadJson, msg.text);

  const ordinal = index + 1;
  const { type, payloadJson } = buildTurnItemPayload(threadId, turnItemId, ordinal, msg);
  stmts.insertEvent.run(turnItemId, threadId, nextVersion(), "turn-item.updated", msg.createdAt, payloadJson, "{}");
  stmts.insertTurnItem.run(turnItemId, threadId, ordinal, type, msg.createdAt, payloadJson);
  stmts.insertPosition.run(threadId, turnItemId, ordinal);
}

interface BatchWriteContext {
  readonly db: DatabaseSync;
  readonly stmts: NativeImportStatements;
  readonly ownedKeys: Set<string>;
  readonly replace: boolean;
}

function insertProviderBinding(
  stmts: NativeImportStatements,
  cursor: WriteCursor,
  spec: NativeImportThreadSpec,
  providerThreadId: string,
): void {
  const providerThreadJson = JSON.stringify(buildProviderThreadPayload(spec, cursor.threadId, providerThreadId));
  stmts.insertEvent.run(
    `${IMPORT_EVENT_PREFIX}:provider-thread:${providerThreadId}`,
    cursor.threadId,
    cursor.nextVersion(),
    "provider-thread.updated",
    spec.updatedAt,
    providerThreadJson,
    JSON.stringify({ driver: spec.driver, providerInstanceId: spec.providerInstanceId }),
  );
  stmts.insertProviderThread.run(
    providerThreadId,
    cursor.threadId,
    spec.driver,
    spec.updatedAt,
    providerThreadJson,
    spec.driver,
    spec.providerInstanceId,
  );
  const resumeCursor =
    spec.driver === "claudeAgent"
      ? { threadId: cursor.threadId, resume: spec.nativeSessionId }
      : { threadId: spec.nativeSessionId };
  const effectiveCwd = spec.worktreePath ?? normalizeWorkspaceRoot(spec.workspaceRoot);
  stmts.upsertRuntime.run(
    cursor.threadId,
    spec.driver,
    spec.driver,
    spec.updatedAt,
    JSON.stringify(resumeCursor),
    JSON.stringify({ cwd: effectiveCwd }),
    spec.providerInstanceId,
  );
}

function writeSingleNativeThread(ctx: BatchWriteContext, spec: NativeImportThreadSpec): NativeImportResult {
  const threadId = nativeImportThreadId(spec.providerInstanceId, spec.nativeSessionId);
  const { projectId } = ensureT3Project(ctx.db, spec.workspaceRoot, spec.projectTitle);
  const bounded = boundImportedMessages(spec.messages);
  const base = {
    threadId,
    nativeSessionId: spec.nativeSessionId,
    projectId,
    messageCount: bounded.messages.length,
    omittedCount: bounded.omittedCount,
  };
  if (bounded.messages.length === 0) return { ...base, status: "skipped-empty" };

  const nativeKey = `${spec.driver}:${spec.nativeSessionId}`;
  const prior = prepareExistingThread(ctx.db, threadId, ctx.replace);
  if (prior === "skip-exists") return { ...base, status: "skipped-exists" };
  if (prior === "skip-runs") return { ...base, status: "skipped-has-runs" };
  if (prior === "none" && ctx.ownedKeys.has(nativeKey)) return { ...base, status: "skipped-owned" };

  const providerThreadId = deriveNativeProviderThreadId(spec.driver, spec.providerInstanceId, spec.nativeSessionId);
  const appThread = buildAppThreadPayload(spec, threadId, projectId, providerThreadId);
  const appThreadJson = JSON.stringify(appThread);
  let streamVersion = nextThreadStreamVersion(ctx.db, threadId);
  const cursor: WriteCursor = {
    threadId,
    nextVersion: () => {
      const current = streamVersion;
      streamVersion += 1;
      return current;
    },
  };

  ctx.stmts.insertEvent.run(
    `${IMPORT_EVENT_PREFIX}:thread:${threadId}:created`,
    threadId,
    cursor.nextVersion(),
    "thread.created",
    spec.createdAt,
    appThreadJson,
    JSON.stringify({ providerInstanceId: spec.providerInstanceId }),
  );
  ctx.stmts.insertThread.run(
    threadId,
    projectId,
    String(appThread.title),
    spec.driver,
    spec.providerInstanceId,
    providerThreadId,
    spec.createdAt,
    spec.updatedAt,
    appThreadJson,
  );

  if (bounded.omittedCount > 0) insertTruncatedNotice(ctx.stmts, cursor, spec.createdAt, bounded.omittedCount);
  bounded.messages.forEach((msg, i) => insertMessageRecords(ctx.stmts, cursor, i, msg));
  insertProviderBinding(ctx.stmts, cursor, spec, providerThreadId);
  ctx.stmts.upsertItemCount.run(threadId, bounded.messages.length + (bounded.omittedCount > 0 ? 1 : 0));
  ctx.ownedKeys.add(nativeKey);

  return { ...base, status: prior === "replaced" ? "replaced" : "imported" };
}

/** Atomically imports native-resumable Claude / Codex threads into T3's `statev2.sqlite`. */
export function writeNativeImportBatch(
  db: DatabaseSync,
  specs: readonly NativeImportThreadSpec[],
  options: { readonly replace?: boolean } = {},
): NativeImportResult[] {
  const ctx: BatchWriteContext = {
    db,
    stmts: prepareStatements(db),
    ownedKeys: listOwnedNativeSessionKeys(db),
    replace: options.replace === true,
  };
  const results: NativeImportResult[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const spec of specs) results.push(writeSingleNativeThread(ctx, spec));
    const maxRow = db.prepare("SELECT COALESCE(MAX(sequence), 0) AS seq FROM orchestration_events").get() as
      { seq?: number } | undefined;
    db.prepare(
      `UPDATE orchestration_v2_projection_metadata
       SET last_sequence = MAX(last_sequence, ?), updated_at = ?
       WHERE projection_name = 'thread-projections'`,
    ).run(maxRow?.seq ?? 0, new Date().toISOString());
    db.exec("COMMIT");
    return results;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
