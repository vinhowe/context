// Pure transcript parser and T3 orchestration-v2 SQLite importer (`historyOrigin: "v1_import"`).
// Mirrors vendor/t3code's ThreadImportService + importedHistory + ProjectionStore so imported
// Antigravity conversations render natively in @context/agents and receive automatic context
// handoff on their first T3 turn.
import type { DatabaseSync } from "node:sqlite";

const IMPORT_PREFIX = "antigravity-import:v1";

export interface ImportedMessage {
  readonly role: "user" | "assistant" | "reasoning";
  readonly text: string;
  readonly createdAt: string;
}

export interface T3ImportThreadSpec {
  readonly conversationId: string;
  readonly projectId: string;
  readonly title: string;
  readonly providerInstanceId: string;
  readonly model: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly pinnedAt: string | null;
  readonly messages: readonly ImportedMessage[];
}

export interface T3WriteResult {
  readonly threadId: string;
  readonly status: "imported" | "replaced" | "skipped-exists" | "skipped-has-runs" | "skipped-empty";
  readonly messageCount: number;
}

interface RawTranscriptStep {
  readonly stepIndex: number;
  readonly source: string;
  readonly type: string;
  readonly createdAt: string;
  readonly content: string;
  readonly thinking: string;
}

/** Normalize Go/SQLite nanosecond timestamps (`2026-12-04 22:12:36.110555037+00:00`) to UTC ISO-8601. */
export function normalizeIsoTimestamp(raw: string | null | undefined, fallback?: string): string {
  if (raw) {
    const msSafe = raw
      .trim()
      .replace(" ", "T")
      .replace(/(\.\d{3})\d+/, "$1");
    const ms = Date.parse(msSafe);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return fallback ?? new Date().toISOString();
}

/** Extract clean user prose from Antigravity's `<USER_REQUEST>` envelope. */
export function extractUserPrompt(raw: string): string {
  const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/u.exec(raw);
  if (match?.[1] !== undefined) return match[1].trim();
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gu, "")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gu, "")
    .trim();
}

function parseRawStep(line: string): RawTranscriptStep | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const r = parsed as Record<string, unknown>;
  if (typeof r.type !== "string" || typeof r.source !== "string") return null;
  return {
    stepIndex: typeof r.step_index === "number" ? r.step_index : 0,
    source: r.source,
    type: r.type,
    createdAt: normalizeIsoTimestamp(typeof r.created_at === "string" ? r.created_at : null),
    content: typeof r.content === "string" ? r.content : "",
    thinking: typeof r.thinking === "string" ? r.thinking : "",
  };
}

function stepToMessages(step: RawTranscriptStep, includeReasoning: boolean): ImportedMessage[] {
  if (step.type === "USER_INPUT" && step.source === "USER_EXPLICIT") {
    const text = extractUserPrompt(step.content);
    return text ? [{ role: "user", text, createdAt: step.createdAt }] : [];
  }
  if (step.type !== "PLANNER_RESPONSE" || step.source !== "MODEL") return [];
  const items: ImportedMessage[] = [];
  if (includeReasoning && step.thinking.trim()) {
    items.push({ role: "reasoning", text: step.thinking.trim(), createdAt: step.createdAt });
  }
  if (step.content.trim()) {
    items.push({ role: "assistant", text: step.content.trim(), createdAt: step.createdAt });
  }
  return items;
}

/** Parse Antigravity's `transcript_full.jsonl` / `transcript.jsonl` into T3 imported history items. */
export function parseAntigravityTranscript(
  jsonl: string,
  options: { readonly includeReasoning?: boolean } = {},
): ImportedMessage[] {
  const includeReasoning = options.includeReasoning === true;
  const steps = jsonl
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseRawStep)
    .filter((step): step is RawTranscriptStep => step !== null)
    .toSorted((a, b) => a.stepIndex - b.stepIndex);
  return steps.flatMap((step) => stepToMessages(step, includeReasoning));
}

export function importedThreadIdFor(conversationId: string): string {
  return `thread:import:agy:${conversationId}`;
}

function buildThreadPayload(spec: T3ImportThreadSpec, threadId: string): Record<string, unknown> {
  return {
    createdBy: "user",
    creationSource: "server",
    id: threadId,
    projectId: spec.projectId,
    title: spec.title.trim() || "Imported Antigravity chat",
    providerInstanceId: spec.providerInstanceId,
    modelSelection: { instanceId: spec.providerInstanceId, model: spec.model },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: spec.branch,
    worktreePath: spec.worktreePath,
    linkedPullRequest: null,
    pullRequests: [],
    branchPullRequest: null,
    activeProviderThreadId: null,
    historyOrigin: "v1_import",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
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

function deleteExistingImport(db: DatabaseSync, threadId: string): void {
  db.prepare("DELETE FROM orchestration_v2_turn_item_positions WHERE thread_id = ?").run(threadId);
  db.prepare("DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id = ?").run(threadId);
  db.prepare("DELETE FROM orchestration_v2_projection_messages WHERE thread_id = ?").run(threadId);
  db.prepare("DELETE FROM orchestration_v2_projection_threads WHERE thread_id = ?").run(threadId);
  db.prepare("DELETE FROM orchestration_events WHERE aggregate_kind = 'thread' AND stream_id = ?").run(threadId);
}

interface ImportStatements {
  readonly insertEvent: ReturnType<DatabaseSync["prepare"]>;
  readonly insertThread: ReturnType<DatabaseSync["prepare"]>;
  readonly insertMessage: ReturnType<DatabaseSync["prepare"]>;
  readonly insertTurnItem: ReturnType<DatabaseSync["prepare"]>;
  readonly insertPosition: ReturnType<DatabaseSync["prepare"]>;
}

function prepareStatements(db: DatabaseSync): ImportStatements {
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
      ) VALUES (?, ?, ?, ?, ?, 'full-access', 'default', NULL, ?, ?, ?, NULL, ?)`,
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

function buildTurnItemPayload(
  threadId: string,
  turnItemId: string,
  ordinal: number,
  msg: ImportedMessage,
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

interface ThreadWriteCursor {
  readonly threadId: string;
  readonly nextVersion: () => number;
}

function insertMessageRecords(
  stmts: ImportStatements,
  cursor: ThreadWriteCursor,
  index: number,
  msg: ImportedMessage,
): void {
  const { threadId, nextVersion } = cursor;
  const ordinal = index + 1;
  const suffix = String(index).padStart(6, "0");
  const turnItemId = `${IMPORT_PREFIX}:turn-item:${threadId}:${suffix}`;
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
      `${IMPORT_PREFIX}:message:${threadId}:${suffix}`,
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

function writeSingleThread(
  db: DatabaseSync,
  stmts: ImportStatements,
  spec: T3ImportThreadSpec,
  replace: boolean,
): T3WriteResult {
  const threadId = importedThreadIdFor(spec.conversationId);
  if (spec.messages.length === 0) return { threadId, status: "skipped-empty", messageCount: 0 };
  const prior = prepareExistingThread(db, threadId, replace);
  if (prior === "skip-exists") return { threadId, status: "skipped-exists", messageCount: spec.messages.length };
  if (prior === "skip-runs") return { threadId, status: "skipped-has-runs", messageCount: spec.messages.length };

  const payload = buildThreadPayload(spec, threadId);
  const payloadJson = JSON.stringify(payload);
  let streamVersion = nextThreadStreamVersion(db, threadId);
  const nextVersion = (): number => {
    const current = streamVersion;
    streamVersion += 1;
    return current;
  };
  stmts.insertEvent.run(
    `${IMPORT_PREFIX}:thread:${threadId}:created`,
    threadId,
    nextVersion(),
    "thread.created",
    spec.createdAt,
    payloadJson,
    JSON.stringify({ providerInstanceId: spec.providerInstanceId }),
  );
  stmts.insertThread.run(
    threadId,
    spec.projectId,
    String(payload.title),
    spec.providerInstanceId,
    spec.providerInstanceId,
    spec.createdAt,
    spec.updatedAt,
    spec.archivedAt,
    payloadJson,
  );
  const cursor: ThreadWriteCursor = { threadId, nextVersion };
  for (let i = 0; i < spec.messages.length; i += 1) {
    const msg = spec.messages[i];
    if (msg) insertMessageRecords(stmts, cursor, i, msg);
  }
  return { threadId, status: prior === "replaced" ? "replaced" : "imported", messageCount: spec.messages.length };
}

/** Atomically import one or more Antigravity conversations into T3's `statev2.sqlite`. */
export function writeT3ImportBatch(
  db: DatabaseSync,
  specs: readonly T3ImportThreadSpec[],
  options: { readonly replace?: boolean } = {},
): T3WriteResult[] {
  const replace = options.replace === true;
  const stmts = prepareStatements(db);
  const results: T3WriteResult[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const spec of specs) {
      results.push(writeSingleThread(db, stmts, spec, replace));
    }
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
