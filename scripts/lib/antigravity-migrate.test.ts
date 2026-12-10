import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import {
  extractUserPrompt,
  importedThreadIdFor,
  normalizeIsoTimestamp,
  parseAntigravityTranscript,
  writeT3ImportBatch,
  type T3ImportThreadSpec,
} from "./antigravity-migrate.ts";

function createTestT3Db(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE orchestration_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      aggregate_kind TEXT NOT NULL,
      stream_id TEXT NOT NULL,
      stream_version INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      command_id TEXT,
      causation_event_id TEXT,
      correlation_id TEXT,
      actor_kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      metadata_json TEXT NOT NULL,
      application_event_version INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      default_provider TEXT NOT NULL,
      runtime_mode TEXT NOT NULL,
      interaction_mode TEXT NOT NULL,
      active_provider_thread_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      deleted_at TEXT,
      payload_json TEXT NOT NULL,
      provider_instance_id TEXT,
      fork_run_ids_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      node_id TEXT,
      role TEXT NOT NULL,
      streaming INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      search_text TEXT
    );
    CREATE TABLE orchestration_v2_projection_turn_items (
      turn_item_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      node_id TEXT,
      provider_thread_id TEXT,
      provider_turn_id TEXT,
      parent_item_id TEXT,
      ordinal INTEGER NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      inline_work_output INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE orchestration_v2_turn_item_positions (
      thread_id TEXT NOT NULL,
      turn_item_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      PRIMARY KEY (thread_id, turn_item_id),
      UNIQUE (thread_id, ordinal)
    );
    CREATE TABLE orchestration_v2_projection_runs (
      run_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      status TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_metadata (
      projection_name TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      last_sequence INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO orchestration_v2_projection_metadata VALUES ('thread-projections', 2, 10, '2026-12-01T00:00:00.000Z');
  `);
  return db;
}

void describe("antigravity-migrate", () => {
  void it("strips Antigravity USER_REQUEST and metadata envelopes", () => {
    const raw = `<USER_REQUEST>\nBuild 3D demos\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>`;
    assert.equal(extractUserPrompt(raw), "Build 3D demos");
    assert.equal(normalizeIsoTimestamp("2026-12-04 22:12:36.110555037+00:00"), "2026-12-04T22:12:36.110Z");
  });

  void it("parses user, assistant, and optional reasoning turns in step order", () => {
    const jsonl = [
      JSON.stringify({
        step_index: 5,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-04T22:12:30Z",
        thinking: "Checking demos",
        content: "All demos built.",
      }),
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: "2026-12-04T22:10:00Z",
        content: "<USER_REQUEST>\nCreate 3D demos\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        created_at: "2026-12-04T22:11:00Z",
        content: "tool stdout ignored",
      }),
    ].join("\n");

    const withoutReasoning = parseAntigravityTranscript(jsonl);
    assert.deepEqual(
      withoutReasoning.map((m) => [m.role, m.text]),
      [
        ["user", "Create 3D demos"],
        ["assistant", "All demos built."],
      ],
    );

    const withReasoning = parseAntigravityTranscript(jsonl, { includeReasoning: true });
    assert.deepEqual(
      withReasoning.map((m) => m.role),
      ["user", "reasoning", "assistant"],
    );
  });

  void it("writes idempotent v1_import threads, skips duplicates, and guards threads with runs", () => {
    const db = createTestT3Db();
    const spec: T3ImportThreadSpec = {
      conversationId: "e47a7819-db4f-4be0-a2d4-6def697fe9d6",
      projectId: "proj-1",
      title: "Interactive 3D Demo Apps",
      providerInstanceId: "antigravity",
      model: "gemini-4-neon",
      branch: "agentic_canvas_3d_demos",
      worktreePath: "/home/vin/.gemini/antigravity/worktrees/note-agent/agentic_canvas_3d_demos",
      createdAt: "2026-12-02T21:22:20.122Z",
      updatedAt: "2026-12-04T22:12:36.110Z",
      archivedAt: null,
      pinnedAt: null,
      messages: [
        { role: "user", text: "Create 3D demos", createdAt: "2026-12-02T21:22:20.122Z" },
        { role: "assistant", text: "Done!", createdAt: "2026-12-04T22:12:30.000Z" },
      ],
    };

    const first = writeT3ImportBatch(db, [spec]);
    assert.deepEqual(first, [
      { threadId: importedThreadIdFor(spec.conversationId), status: "imported", messageCount: 2 },
    ]);

    const threadRow = db
      .prepare("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?")
      .get(importedThreadIdFor(spec.conversationId)) as { payload_json: string };
    const decoded = JSON.parse(threadRow.payload_json) as { historyOrigin: string; worktreePath: string };
    assert.equal(decoded.historyOrigin, "v1_import");
    assert.equal(decoded.worktreePath, spec.worktreePath);

    const posCount = db.prepare("SELECT COUNT(*) AS c FROM orchestration_v2_turn_item_positions").get() as {
      c: number;
    };
    assert.equal(posCount.c, 2);

    const events = db
      .prepare(
        "SELECT stream_version, event_type, application_event_version FROM orchestration_events WHERE stream_id = ? ORDER BY sequence",
      )
      .all(importedThreadIdFor(spec.conversationId)) as {
      stream_version: number;
      event_type: string;
      application_event_version: number;
    }[];
    assert.deepEqual(
      events.map((e) => [e.stream_version, e.event_type, e.application_event_version]),
      [
        [0, "thread.created", 2],
        [1, "message.updated", 2],
        [2, "turn-item.updated", 2],
        [3, "message.updated", 2],
        [4, "turn-item.updated", 2],
      ],
    );

    assert.equal(writeT3ImportBatch(db, [spec])[0]?.status, "skipped-exists");
    assert.equal(writeT3ImportBatch(db, [spec], { replace: true })[0]?.status, "replaced");

    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES ('run-1', ?, 'completed')").run(
      importedThreadIdFor(spec.conversationId),
    );
    assert.equal(writeT3ImportBatch(db, [spec], { replace: true })[0]?.status, "skipped-has-runs");
    db.close();
  });
});
