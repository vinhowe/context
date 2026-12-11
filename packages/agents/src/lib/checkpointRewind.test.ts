import {
  CheckpointId,
  CheckpointScopeId,
  RunId,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2CheckpointFileSummary,
  type OrchestrationV2CheckpointScope,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  checkpointBlockReasonKey,
  evaluateCheckpointRewind,
  providerSupportsRollback,
  summarizeCheckpointItem,
  type CheckpointTurnItem,
} from "./checkpointRewind.svelte";

const SCOPE_ROOT = CheckpointScopeId.make("scope-root");
const SCOPE_REPO = CheckpointScopeId.make("scope-repo");
const CP_1 = CheckpointId.make("cp-1");
const CP_2 = CheckpointId.make("cp-2");

function makeFile(path: string, additions: number, deletions: number): OrchestrationV2CheckpointFileSummary {
  return { path, kind: "modified", additions, deletions };
}

function makeItem(overrides: Partial<CheckpointTurnItem> = {}): CheckpointTurnItem {
  return {
    type: "checkpoint",
    id: "item-1",
    checkpointId: CP_1,
    scopeId: SCOPE_ROOT,
    files: [makeFile("src/a.ts", 10, 2)],
    ...overrides,
  } as unknown as CheckpointTurnItem;
}

function makeRecord(overrides: Partial<OrchestrationV2Checkpoint> = {}): OrchestrationV2Checkpoint {
  return {
    id: CP_1,
    scopeId: SCOPE_ROOT,
    status: "ready",
    ordinalWithinScope: 1,
    appRunOrdinal: 1,
    runId: RunId.make("run-1"),
    files: [makeFile("src/a.ts", 10, 2), makeFile("src/b.ts", 4, 1)],
    ...overrides,
  } as unknown as OrchestrationV2Checkpoint;
}

const ROOT_SCOPE = { id: SCOPE_ROOT } as unknown as OrchestrationV2CheckpointScope;
const REPO_SCOPE = { id: SCOPE_REPO, repositoryPath: "apps/sub" } as unknown as OrchestrationV2CheckpointScope;

describe("summarizeCheckpointItem", () => {
  it("computes counts and totals from inline files", () => {
    const summary = summarizeCheckpointItem(makeItem(), {
      checkpoints: [makeRecord()],
      checkpointScopes: [ROOT_SCOPE],
    });
    expect(summary).toMatchObject({
      checkpointId: CP_1,
      scopeId: SCOPE_ROOT,
      fileCount: 1,
      additions: 10,
      deletions: 2,
      status: "ready",
      isRepositoryScope: false,
    });
  });

  it("restores omitted files from the matching projection checkpoint record", () => {
    const item = makeItem({ files: [], filesOmitted: true });
    const summary = summarizeCheckpointItem(item, {
      checkpoints: [makeRecord()],
      checkpointScopes: [ROOT_SCOPE],
    });
    expect(summary.files).toHaveLength(2);
    expect(summary.fileCount).toBe(2);
    expect(summary.additions).toBe(14);
    expect(summary.deletions).toBe(3);
  });

  it("prefers filesTotal when wire truncated the file list", () => {
    const item = makeItem({ filesTotal: { count: 9, additions: 120, deletions: 45 } });
    const summary = summarizeCheckpointItem(item, {
      checkpoints: [makeRecord()],
      checkpointScopes: [ROOT_SCOPE],
    });
    expect(summary.fileCount).toBe(9);
    expect(summary.additions).toBe(120);
    expect(summary.deletions).toBe(45);
  });

  it("identifies repository-scoped checkpoints", () => {
    const item = makeItem({ scopeId: SCOPE_REPO });
    const summary = summarizeCheckpointItem(item, {
      checkpoints: [makeRecord({ scopeId: SCOPE_REPO })],
      checkpointScopes: [ROOT_SCOPE, REPO_SCOPE],
    });
    expect(summary.isRepositoryScope).toBe(true);
  });
});

describe("evaluateCheckpointRewind", () => {
  const baseProjection = {
    checkpoints: [makeRecord()],
    checkpointScopes: [ROOT_SCOPE, REPO_SCOPE],
  };

  it("enables both chat and file rewind for a ready local checkpoint in a worktree", () => {
    const state = evaluateCheckpointRewind({
      item: makeItem(),
      visibility: "local",
      projection: baseProjection,
      worktreePath: "/tmp/worktree",
      runId: null,
      supportsConversationRollback: true,
    });
    expect(state).toEqual({ canRewind: true, blockReason: null, canRestoreFiles: true });
  });

  it("offers chat-only rewind outside an isolated worktree", () => {
    const state = evaluateCheckpointRewind({
      item: makeItem(),
      visibility: "local",
      projection: baseProjection,
      worktreePath: null,
      runId: null,
      supportsConversationRollback: true,
    });
    expect(state).toEqual({ canRewind: true, blockReason: null, canRestoreFiles: false });
  });

  it("offers chat-only rewind when checkpoint snapshot is missing or errored", () => {
    const state = evaluateCheckpointRewind({
      item: makeItem(),
      visibility: "local",
      projection: { checkpoints: [makeRecord({ status: "missing" })], checkpointScopes: [ROOT_SCOPE] },
      worktreePath: "/tmp/worktree",
      runId: null,
      supportsConversationRollback: true,
    });
    expect(state).toEqual({ canRewind: true, blockReason: null, canRestoreFiles: false });
  });

  it("blocks inherited, repository-scoped, stale, missing, unsupported, and running states", () => {
    expect(
      evaluateCheckpointRewind({
        item: makeItem(),
        visibility: "inherited",
        projection: baseProjection,
        worktreePath: "/wt",
        runId: null,
        supportsConversationRollback: true,
      }).blockReason,
    ).toBe("inherited");

    expect(
      evaluateCheckpointRewind({
        item: makeItem({ scopeId: SCOPE_REPO }),
        visibility: "local",
        projection: baseProjection,
        worktreePath: "/wt",
        runId: null,
        supportsConversationRollback: true,
      }).blockReason,
    ).toBe("repository_scope");

    expect(
      evaluateCheckpointRewind({
        item: makeItem({ checkpointId: CP_2 }),
        visibility: "local",
        projection: baseProjection,
        worktreePath: "/wt",
        runId: null,
        supportsConversationRollback: true,
      }).blockReason,
    ).toBe("missing");

    expect(
      evaluateCheckpointRewind({
        item: makeItem(),
        visibility: "local",
        projection: { checkpoints: [makeRecord({ status: "stale" })], checkpointScopes: [ROOT_SCOPE] },
        worktreePath: "/wt",
        runId: null,
        supportsConversationRollback: true,
      }).blockReason,
    ).toBe("stale");

    expect(
      evaluateCheckpointRewind({
        item: makeItem(),
        visibility: "local",
        projection: baseProjection,
        worktreePath: "/wt",
        runId: null,
        supportsConversationRollback: false,
      }).blockReason,
    ).toBe("unsupported_provider");

    expect(
      evaluateCheckpointRewind({
        item: makeItem(),
        visibility: "local",
        projection: baseProjection,
        worktreePath: "/wt",
        runId: RunId.make("active-run"),
        supportsConversationRollback: true,
      }).blockReason,
    ).toBe("running");
  });
});

describe("providerSupportsRollback & block reason keys", () => {
  it("returns false only when the matching provider explicitly sets supportsConversationRollback to false", () => {
    const list = [
      { instanceId: "p-yes", supportsConversationRollback: true },
      { instanceId: "p-no", supportsConversationRollback: false },
      { instanceId: "p-default" },
    ] as unknown as ServerProvider[];
    expect(providerSupportsRollback(list, "p-yes")).toBe(true);
    expect(providerSupportsRollback(list, "p-no")).toBe(false);
    expect(providerSupportsRollback(list, "p-default")).toBe(true);
    expect(providerSupportsRollback(list, "unknown")).toBe(true);
    expect(providerSupportsRollback(list, undefined)).toBe(true);
  });

  it("maps user-facing block reasons to catalog keys", () => {
    expect(checkpointBlockReasonKey("running")).toBe("agents.checkpoint.blocked_running");
    expect(checkpointBlockReasonKey("unsupported_provider")).toBe("agents.checkpoint.blocked_unsupported");
    expect(checkpointBlockReasonKey("stale")).toBe("agents.checkpoint.blocked_stale");
    expect(checkpointBlockReasonKey("inherited")).toBe("agents.checkpoint.blocked_inherited");
    expect(checkpointBlockReasonKey("missing")).toBeNull();
    expect(checkpointBlockReasonKey(null)).toBeNull();
  });
});
