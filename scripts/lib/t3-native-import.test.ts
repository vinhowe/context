import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { encodeClaudeProjectDir, parseClaudeJsonlLine } from "./claude-source.ts";
import { isCodexDesktopCandidate, parseCodexHistoryItem } from "./codex-source.ts";
import {
  boundImportedMessages,
  deriveNativeProviderThreadId,
  isScratchpadPath,
  nativeImportThreadId,
  sanitizeThreadTitle,
  type NativeImportThreadSpec,
} from "./t3-import-types.ts";
import { ensureT3Project, writeNativeImportBatch } from "./t3-native-import.ts";

function createTestNativeT3Db(): DatabaseSync {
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
    CREATE TABLE projection_projects (
      project_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      scripts_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      default_model_selection_json TEXT,
      default_thread_env_mode TEXT,
      favicon_path TEXT,
      auto_pull INTEGER NOT NULL DEFAULT 0,
      project_icon_json TEXT,
      pinned_at TEXT,
      archived_at TEXT,
      has_custom_title INTEGER NOT NULL DEFAULT 0,
      tracked_folders_json TEXT NOT NULL DEFAULT '[]'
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
    CREATE TABLE orchestration_v2_projection_provider_threads (
      provider_thread_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      owner_node_id TEXT,
      provider TEXT NOT NULL,
      provider_session_id TEXT,
      status TEXT NOT NULL,
      first_run_ordinal INTEGER,
      last_run_ordinal INTEGER,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      driver TEXT,
      provider_instance_id TEXT
    );
    CREATE TABLE provider_session_runtime (
      thread_id TEXT PRIMARY KEY,
      provider_name TEXT NOT NULL,
      adapter_key TEXT NOT NULL,
      runtime_mode TEXT NOT NULL,
      status TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      resume_cursor_json TEXT,
      runtime_payload_json TEXT,
      provider_instance_id TEXT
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
    CREATE TABLE orchestration_v2_projection_thread_item_counts (
      thread_id TEXT PRIMARY KEY,
      item_count INTEGER NOT NULL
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

void describe("t3-import-types helpers", () => {
  void it("identifies scratchpad and temp paths", () => {
    assert.equal(isScratchpadPath("/tmp/test-run"), true);
    assert.equal(isScratchpadPath("/private/tmp/foo"), true);
    assert.equal(isScratchpadPath("/Users/vin/Library/Application Support/Claude/scratch-workspaces/abc"), true);
    assert.equal(isScratchpadPath("/Users/vin/Documents/Codex/playground"), true);
    assert.equal(isScratchpadPath("/home/vin/.t3/scratch/123"), true);
    assert.equal(isScratchpadPath("/home/vin/dev/note-agent"), false);
    assert.equal(sanitizeThreadTitle("\n# Project Spec: Toy\nLine 2"), "Project Spec: Toy");
  });

  void it("bounds long transcripts keeping the first user prompt and most recent messages", () => {
    const messages = Array.from({ length: 10 }, (_, idx) => ({
      role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
      text: `msg-${String(idx)}`,
      createdAt: `2026-12-10T00:00:0${String(idx)}.000Z`,
    }));
    const bounded = boundImportedMessages(messages, 4, 20);
    assert.equal(bounded.omittedCount, 6);
    assert.deepEqual(
      bounded.messages.map((m) => m.text),
      ["msg-0", "msg-7", "msg-8", "msg-9"],
    );
  });
});

void describe("claude and codex parsers", () => {
  void it("parses Claude JSONL lines and skips meta, sidechain, synthetic, and local-command entries", () => {
    assert.equal(encodeClaudeProjectDir("/home/vin/dev/note-agent"), "-home-vin-dev-note-agent");
    const okUser = parseClaudeJsonlLine(
      JSON.stringify({
        type: "user",
        timestamp: "2026-12-10T10:00:00.000Z",
        message: { role: "user", content: [{ type: "text", text: "Fix build" }] },
      }),
    );
    assert.deepEqual(okUser, { role: "user", text: "Fix build", createdAt: "2026-12-10T10:00:00.000Z" });
    assert.equal(
      parseClaudeJsonlLine(JSON.stringify({ type: "api-request-blob", message: { role: "user", content: "blob" } })),
      null,
    );
    assert.equal(
      parseClaudeJsonlLine(
        JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content: "ignored" } }),
      ),
      null,
    );
    assert.equal(
      parseClaudeJsonlLine(
        JSON.stringify({ type: "user", message: { role: "user", content: "<local-command-caveat>x" } }),
      ),
      null,
    );
    assert.equal(
      parseClaudeJsonlLine(
        JSON.stringify({
          type: "user",
          message: { role: "user", content: "<system-reminder>hidden</system-reminder>" },
        }),
      ),
      null,
    );
    assert.equal(
      parseClaudeJsonlLine(
        JSON.stringify({ type: "assistant", message: { role: "assistant", model: "<synthetic>", content: "x" } }),
      ),
      null,
    );
  });

  void it("parses Codex thread_history_1 items", () => {
    const user = parseCodexHistoryItem(
      {
        item_type: "userMessage",
        created_at_ms: 1796900000000,
        item_json: JSON.stringify({ content: [{ type: "text", text: "Hello Codex" }] }),
      },
      "2026-12-01T00:00:00.000Z",
    );
    assert.ok(user);
    assert.equal(user.role, "user");
    assert.equal(user.text, "Hello Codex");

    const agent = parseCodexHistoryItem(
      { item_type: "agentMessage", created_at_ms: null, item_json: JSON.stringify({ text: "Hi back" }) },
      "2026-12-01T00:00:00.000Z",
    );
    assert.deepEqual(agent, { role: "assistant", text: "Hi back", createdAt: "2026-12-01T00:00:00.000Z" });

    const refs = new Set(["cli-opened-in-desktop"]);
    assert.equal(
      isCodexDesktopCandidate({ id: "v1", source: "vscode", originator: "codex_cli_rs", cwd: "/mnt/rag" }, refs),
      true,
    );
    assert.equal(
      isCodexDesktopCandidate({ id: "t3", source: "vscode", originator: "T3 Code", cwd: "/mnt/rag" }, refs),
      false,
    );
    assert.equal(
      isCodexDesktopCandidate(
        { id: "cli-opened-in-desktop", source: "cli", originator: "codex_cli_rs", cwd: "/mnt/rag" },
        refs,
      ),
      true,
    );
    assert.equal(
      isCodexDesktopCandidate({ id: "cli-only", source: "cli", originator: "codex_cli_rs", cwd: "/mnt/rag" }, refs),
      false,
    );
  });
});

void describe("writeNativeImportBatch", () => {
  void it("imports Claude and Codex native-resumable threads with projects, runtimes, dedupe, and run guards", () => {
    const db = createTestNativeT3Db();
    const claudeSpec: NativeImportThreadSpec = {
      driver: "claudeAgent",
      providerInstanceId: "claudeAgent",
      nativeSessionId: "11111111-2222-4333-8444-555555555555",
      workspaceRoot: "/home/vin/dev/note-agent",
      title: "Claude native pilot",
      model: "claude-opus-5-5",
      branch: "main",
      worktreePath: "/home/vin/dev/note-agent-wt",
      createdAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:05:00.000Z",
      pinnedAt: null,
      messages: [
        { role: "user", text: "Inspect repo", createdAt: "2026-12-10T10:00:00.000Z" },
        { role: "assistant", text: "Looks good", createdAt: "2026-12-10T10:05:00.000Z" },
      ],
    };
    const codexSpec: NativeImportThreadSpec = {
      driver: "codex",
      providerInstanceId: "codex",
      nativeSessionId: "019d8000-0000-7000-8000-000000000001",
      workspaceRoot: "/home/vin/dev/note-agent",
      title: "Codex native pilot",
      model: "gpt-6-astra",
      branch: "feat/x",
      worktreePath: null,
      createdAt: "2026-12-10T11:00:00.000Z",
      updatedAt: "2026-12-10T11:02:00.000Z",
      pinnedAt: "2026-12-10T11:02:00.000Z",
      messages: [{ role: "user", text: "Run tests", createdAt: "2026-12-10T11:00:00.000Z" }],
    };

    const res = writeNativeImportBatch(db, [claudeSpec, codexSpec]);
    assert.deepEqual(
      res.map((r) => [r.status, r.messageCount]),
      [
        ["imported", 2],
        ["imported", 1],
      ],
    );
    assert.equal(ensureT3Project(db, "/home/vin/dev/note-agent").created, false);

    const claudeTid = nativeImportThreadId("claudeAgent", claudeSpec.nativeSessionId);
    const claudePt = db
      .prepare(
        "SELECT provider_thread_id, payload_json FROM orchestration_v2_projection_provider_threads WHERE thread_id = ?",
      )
      .get(claudeTid) as { provider_thread_id: string; payload_json: string };
    assert.equal(
      claudePt.provider_thread_id,
      deriveNativeProviderThreadId("claudeAgent", "claudeAgent", claudeSpec.nativeSessionId),
    );
    const ptJson = JSON.parse(claudePt.payload_json) as {
      nativeThreadRef: { driver: string; nativeId: string; strength: string };
    };
    assert.deepEqual(ptJson.nativeThreadRef, {
      driver: "claudeAgent",
      nativeId: claudeSpec.nativeSessionId,
      strength: "strong",
    });

    const claudeRt = db
      .prepare("SELECT resume_cursor_json, runtime_payload_json FROM provider_session_runtime WHERE thread_id = ?")
      .get(claudeTid) as { resume_cursor_json: string; runtime_payload_json: string };
    assert.deepEqual(JSON.parse(claudeRt.resume_cursor_json), {
      threadId: claudeTid,
      resume: claudeSpec.nativeSessionId,
    });
    assert.deepEqual(JSON.parse(claudeRt.runtime_payload_json), { cwd: "/home/vin/dev/note-agent-wt" });

    const codexTid = nativeImportThreadId("codex", codexSpec.nativeSessionId);
    const codexRt = db
      .prepare("SELECT resume_cursor_json FROM provider_session_runtime WHERE thread_id = ?")
      .get(codexTid) as { resume_cursor_json: string };
    assert.deepEqual(JSON.parse(codexRt.resume_cursor_json), { threadId: codexSpec.nativeSessionId });

    // Idempotency, replace, and run guard:
    assert.equal(writeNativeImportBatch(db, [claudeSpec])[0]?.status, "skipped-exists");
    assert.equal(writeNativeImportBatch(db, [claudeSpec], { replace: true })[0]?.status, "replaced");
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES ('run-1', ?, 'completed')").run(claudeTid);
    assert.equal(writeNativeImportBatch(db, [claudeSpec], { replace: true })[0]?.status, "skipped-has-runs");

    // Owned-session dedupe when another T3 thread already owns the native session ID:
    const ownedNativeId = "019d9000-0000-7000-8000-000000000009";
    db.prepare(
      `INSERT INTO orchestration_v2_projection_threads VALUES ('other-t3-thread', ?, 'Native', 'codex', 'full-access', 'default', 'pt-other', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z', NULL, NULL, '{}', 'codex', NULL)`,
    ).run(res[0]?.projectId ?? "p1");
    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_threads VALUES ('pt-other', 'other-t3-thread', NULL, 'codex', NULL, 'idle', NULL, NULL, '2026-12-10T00:00:00Z', ?, 'codex', 'codex')`,
    ).run(JSON.stringify({ nativeThreadRef: { driver: "codex", nativeId: ownedNativeId, strength: "strong" } }));
    const dupRes = writeNativeImportBatch(db, [{ ...codexSpec, nativeSessionId: ownedNativeId }]);
    assert.equal(dupRes[0]?.status, "skipped-owned");
    db.close();
  });
});
