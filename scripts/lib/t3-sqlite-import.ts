// Shared T3 server daemon lifecycle and orchestration-v2 SQLite projection writer
// used by Antigravity and Claude/Codex desktop migration scripts.
import { spawn } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

interface ServerRuntimeInfo {
  readonly pid: number;
  readonly host: string;
  readonly port: number;
  readonly origin: string;
  readonly serverVersion: string;
}

function readRuntimeInfo(t3Home: string): ServerRuntimeInfo | null {
  const path = join(t3Home, "userdata", "server-runtime.json");
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const r = parsed as Record<string, unknown>;
    if (typeof r.pid !== "number" || typeof r.port !== "number" || typeof r.origin !== "string") return null;
    return {
      pid: r.pid,
      host: typeof r.host === "string" ? r.host : "127.0.0.1",
      port: r.port,
      origin: r.origin,
      serverVersion: typeof r.serverVersion === "string" ? r.serverVersion : "0.1.13",
    };
  } catch {
    return null;
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopT3Server(runtime: ServerRuntimeInfo): Promise<void> {
  if (!isPidAlive(runtime.pid)) return;
  process.kill(runtime.pid, "SIGTERM");
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (!isPidAlive(runtime.pid)) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for t3 serve (pid ${String(runtime.pid)}) to stop.`);
}

async function restartT3Server(t3Home: string, runtime: ServerRuntimeInfo, logName: string): Promise<void> {
  const bin = join(t3Home, "runtime", "versions", runtime.serverVersion, "t3");
  if (!existsSync(bin)) throw new Error(`T3 runtime binary not found at ${bin}`);
  const logsDir = join(t3Home, "userdata", "logs");
  mkdirSync(logsDir, { recursive: true });
  const logFd = openSync(join(logsDir, logName), "a");
  try {
    const args = ["serve", "--host", runtime.host, "--port", String(runtime.port), "--base-dir", t3Home];
    const child = spawn(bin, args, {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: { ...process.env, T3CODE_HOME: t3Home, T3CODE_NO_BROWSER: "1" },
    });
    child.unref();
  } finally {
    closeSync(logFd);
  }
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${runtime.origin}/.well-known/t3/environment`, { signal: AbortSignal.timeout(1_000) });
      if (res.ok) return;
    } catch {
      // Starting.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for restarted t3 serve on ${runtime.origin}`);
}

export interface ApplyMigrationOptions {
  readonly t3Home: string;
  readonly dbPath: string;
  readonly noRestart: boolean;
  readonly backupTag: string;
  readonly logName: string;
}

/** Stop local `t3 serve`, back up `statev2.sqlite`, run a DB mutation callback, and restart `t3 serve`. */
export async function applyMigration<T>(opts: ApplyMigrationOptions, run: (db: DatabaseSync) => T): Promise<T> {
  const runtime = opts.noRestart ? null : readRuntimeInfo(opts.t3Home);
  const wasRunning = runtime !== null && isPidAlive(runtime.pid);
  if (wasRunning) {
    console.log(`\nStopping t3 serve (pid ${String(runtime.pid)}, ${runtime.origin}) for atomic import...`);
    await stopT3Server(runtime);
  }
  const backupPath = `${opts.dbPath}.pre-${opts.backupTag}-${String(Date.now())}.bak`;
  copyFileSync(opts.dbPath, backupPath);
  console.log(`Backed up statev2.sqlite -> ${backupPath}`);
  try {
    const db = new DatabaseSync(opts.dbPath);
    try {
      return run(db);
    } finally {
      db.close();
    }
  } finally {
    if (wasRunning) {
      console.log(`Restarting t3 serve on ${runtime.origin}...`);
      await restartT3Server(opts.t3Home, runtime, opts.logName);
      console.log("t3 serve is back online.");
    }
  }
}

export interface ImportedHistoryMessage {
  readonly role: "user" | "assistant" | "reasoning";
  readonly text: string;
  readonly createdAt: string;
}

export interface ThreadPayloadSpec {
  readonly threadId: string;
  readonly projectId: string;
  readonly title: string;
  readonly createdBy: "user" | "system";
  readonly defaultProvider: string;
  readonly providerInstanceId: string;
  readonly model: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly activeProviderThreadId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly pinnedAt: string | null;
}

export interface BaseImportStatements {
  readonly insertEvent: ReturnType<DatabaseSync["prepare"]>;
  readonly insertThread: ReturnType<DatabaseSync["prepare"]>;
  readonly insertMessage: ReturnType<DatabaseSync["prepare"]>;
  readonly insertTurnItem: ReturnType<DatabaseSync["prepare"]>;
  readonly insertPosition: ReturnType<DatabaseSync["prepare"]>;
}

export interface ThreadWriteCursor {
  readonly threadId: string;
  readonly nextVersion: () => number;
}

export function prepareBaseImportStatements(db: DatabaseSync): BaseImportStatements {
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
      ) VALUES (?, ?, ?, ?, ?, 'full-access', 'default', ?, ?, ?, ?, NULL, ?)`,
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
  };
}

function deleteExistingImport(db: DatabaseSync, threadId: string, extraTables: readonly string[] = []): void {
  const tables = [
    "orchestration_v2_turn_item_positions",
    "orchestration_v2_projection_turn_items",
    "orchestration_v2_projection_messages",
    ...extraTables,
    "orchestration_v2_projection_threads",
  ];
  for (const table of tables) db.prepare(`DELETE FROM ${table} WHERE thread_id = ?`).run(threadId);
  db.prepare("DELETE FROM orchestration_events WHERE aggregate_kind = 'thread' AND stream_id = ?").run(threadId);
}

export function prepareExistingThread(
  db: DatabaseSync,
  threadId: string,
  replace: boolean,
  extraTables: readonly string[] = [],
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
  deleteExistingImport(db, threadId, extraTables);
  return "replaced";
}

export function createThreadWriteCursor(db: DatabaseSync, threadId: string): ThreadWriteCursor {
  const row = db
    .prepare(
      "SELECT COALESCE(MAX(stream_version) + 1, 0) AS nextVersion FROM orchestration_events WHERE aggregate_kind = 'thread' AND stream_id = ?",
    )
    .get(threadId) as { nextVersion?: number } | undefined;
  let streamVersion = row?.nextVersion ?? 0;
  return {
    threadId,
    nextVersion: () => {
      const current = streamVersion;
      streamVersion += 1;
      return current;
    },
  };
}

function buildThreadPayload(spec: ThreadPayloadSpec): Record<string, unknown> {
  return {
    createdBy: spec.createdBy,
    creationSource: "server",
    id: spec.threadId,
    projectId: spec.projectId,
    title: spec.title,
    providerInstanceId: spec.providerInstanceId,
    modelSelection: { instanceId: spec.providerInstanceId, model: spec.model },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: spec.branch,
    worktreePath: spec.worktreePath,
    linkedPullRequest: null,
    pullRequests: [],
    branchPullRequest: null,
    activeProviderThreadId: spec.activeProviderThreadId,
    historyOrigin: "v1_import",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: spec.threadId },
    forkedFrom: null,
    createdAt: spec.createdAt,
    updatedAt: spec.updatedAt,
    archivedAt: spec.archivedAt,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: spec.pinnedAt,
    pinOrderKey: null,
    activeOrderKey: null,
    lastVisitedAt: spec.updatedAt,
    titleRegeneration: null,
    titleRenamed: true,
    deletedAt: null,
  };
}

export function insertThreadRecord(
  stmts: BaseImportStatements,
  cursor: ThreadWriteCursor,
  eventPrefix: string,
  spec: ThreadPayloadSpec,
): void {
  const payloadJson = JSON.stringify(buildThreadPayload(spec));
  stmts.insertEvent.run(
    `${eventPrefix}:thread:${spec.threadId}:created`,
    spec.threadId,
    cursor.nextVersion(),
    "thread.created",
    spec.createdAt,
    payloadJson,
    JSON.stringify({ providerInstanceId: spec.providerInstanceId }),
  );
  stmts.insertThread.run(
    spec.threadId,
    spec.projectId,
    spec.title,
    spec.defaultProvider,
    spec.providerInstanceId,
    spec.activeProviderThreadId,
    spec.createdAt,
    spec.updatedAt,
    spec.archivedAt,
    payloadJson,
  );
}

function buildTurnItemPayload(
  threadId: string,
  turnItemId: string,
  ordinal: number,
  msg: ImportedHistoryMessage,
): { readonly type: string; readonly payloadJson: string } {
  const common = {
    id: turnItemId,
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: null,
    startedAt: msg.createdAt,
    completedAt: msg.createdAt,
    updatedAt: msg.createdAt,
  };
  if (msg.role === "reasoning") {
    return {
      type: "reasoning",
      payloadJson: JSON.stringify({ ...common, type: "reasoning", text: msg.text, streaming: false }),
    };
  }
  const messageId = `${threadId}:${String(ordinal - 1).padStart(6, "0")}`;
  if (msg.role === "user") {
    return {
      type: "user_message",
      payloadJson: JSON.stringify({
        ...common,
        createdBy: "user",
        creationSource: "server",
        type: "user_message",
        messageId,
        inputIntent: "turn_start",
        text: msg.text,
        attachments: [],
      }),
    };
  }
  return {
    type: "assistant_message",
    payloadJson: JSON.stringify({ ...common, type: "assistant_message", messageId, text: msg.text, streaming: false }),
  };
}

export function insertMessageRecords(
  stmts: BaseImportStatements,
  cursor: ThreadWriteCursor,
  eventPrefix: string,
  index: number,
  msg: ImportedHistoryMessage,
): void {
  const { threadId, nextVersion } = cursor;
  const ordinal = index + 1;
  const suffix = String(index).padStart(6, "0");
  const turnItemId = `${eventPrefix}:turn-item:${threadId}:${suffix}`;
  if (msg.role !== "reasoning") {
    const messageId = `${threadId}:${suffix}`;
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
      `${eventPrefix}:message:${threadId}:${suffix}`,
      threadId,
      nextVersion(),
      "message.updated",
      msg.createdAt,
      msgPayloadJson,
      "{}",
    );
    stmts.insertMessage.run(messageId, threadId, msg.role, msg.createdAt, msg.createdAt, msgPayloadJson, msg.text);
  }
  const { type, payloadJson } = buildTurnItemPayload(threadId, turnItemId, ordinal, msg);
  stmts.insertEvent.run(turnItemId, threadId, nextVersion(), "turn-item.updated", msg.createdAt, payloadJson, "{}");
  stmts.insertTurnItem.run(turnItemId, threadId, ordinal, type, msg.createdAt, payloadJson);
  stmts.insertPosition.run(threadId, turnItemId, ordinal);
}

/** Run a batch of projection writes in an atomic transaction and advance `thread-projections.last_sequence`. */
export function runImportTransaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    const maxRow = db.prepare("SELECT COALESCE(MAX(sequence), 0) AS seq FROM orchestration_events").get() as
      { seq?: number } | undefined;
    db.prepare(
      `UPDATE orchestration_v2_projection_metadata
       SET last_sequence = MAX(last_sequence, ?), updated_at = ?
       WHERE projection_name = 'thread-projections'`,
    ).run(maxRow?.seq ?? 0, new Date().toISOString());
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
