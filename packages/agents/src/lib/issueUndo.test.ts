import { projectIssues, type IssueOp } from "@context/issues/core";
import { describe, expect, it } from "vitest";

import { applyIssueUndo, IssueUndoStack, isUndoShortcut, type IssueUndoStore, type UndoKeyInput } from "./issueUndo";

const key = (overrides: Partial<UndoKeyInput> = {}): UndoKeyInput => ({
  key: "z",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  ...overrides,
});

function createFakeStore(initialBlockers: Record<string, string[]> = {}) {
  const calls: string[] = [];
  const byId = new Map<string, { blockedBy: string[] }>(
    Object.entries(initialBlockers).map(([id, blockedBy]) => [id, { blockedBy: [...blockedBy] }]),
  );
  const store: IssueUndoStore = {
    byId,
    setStatus: (id, status, options) => {
      calls.push(`status:${id}:${status}${options?.commit ? `:${options.commit}` : ""}`);
      return Promise.resolve();
    },
    edit: (id, patch) => {
      calls.push(`edit:${id}:${patch.title ?? ""}:${patch.body ?? ""}:${patch.app ?? "null"}`);
      return Promise.resolve();
    },
    toggleBlocker: (id, blockerId) => {
      const entry = byId.get(id) ?? { blockedBy: [] };
      byId.set(id, entry);
      const exists = entry.blockedBy.includes(blockerId);
      entry.blockedBy = exists ? entry.blockedBy.filter((b) => b !== blockerId) : [...entry.blockedBy, blockerId];
      calls.push(`blocker:${id}:${exists ? "removed" : "added"}:${blockerId}`);
      return Promise.resolve(exists ? "removed" : "added");
    },
    saveCopy: (copyId, status) => {
      calls.push(`copy:${copyId}:${status}`);
      return Promise.resolve();
    },
  };
  return { store, calls };
}

describe("IssueUndoStack", () => {
  it("pushes, peeks, pops in LIFO order, and enforces max capacity", () => {
    const stack = new IssueUndoStack(2);
    expect(stack.size).toBe(0);
    expect(stack.pop()).toBeNull();

    stack.push({ kind: "status", issueId: "i-1", previousStatus: "open", label: "closing i-1" });
    stack.push({ kind: "status", issueId: "i-2", previousStatus: "verify", label: "closing i-2" });
    stack.push({ kind: "status", issueId: "i-3", previousStatus: "later", label: "promoting i-3" });

    expect(stack.size).toBe(2);
    expect(stack.peek()?.label).toBe("promoting i-3");
    expect(stack.pop()?.label).toBe("promoting i-3");
    expect(stack.pop()?.label).toBe("closing i-2");
    expect(stack.pop()).toBeNull();
  });
});

describe("isUndoShortcut", () => {
  it("matches Cmd+Z and Ctrl+Z without Shift, Alt, or IME", () => {
    expect(isUndoShortcut(key({ metaKey: true }))).toBe(true);
    expect(isUndoShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isUndoShortcut(key({ key: "Z", metaKey: true }))).toBe(true);

    expect(isUndoShortcut(key())).toBe(false);
    expect(isUndoShortcut(key({ metaKey: true, shiftKey: true }))).toBe(false);
    expect(isUndoShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isUndoShortcut(key({ metaKey: true, ctrlKey: true }))).toBe(false);
    expect(isUndoShortcut(key({ metaKey: true, altKey: true }))).toBe(false);
    expect(isUndoShortcut(key({ metaKey: true, isComposing: true }))).toBe(false);
    expect(isUndoShortcut(key({ key: "x", metaKey: true }))).toBe(false);
  });
});

describe("applyIssueUndo", () => {
  it("reverses status, edit, blocker, and copy mutations", async () => {
    const { store, calls } = createFakeStore({ "i-1": ["i-blk"] });

    expect(
      await applyIssueUndo({ kind: "status", issueId: "i-1", previousStatus: "verify", label: "closing i-1" }, store),
    ).toEqual({ message: "Undid closing i-1", focusIssueId: "i-1" });

    expect(
      await applyIssueUndo(
        {
          kind: "edit",
          issueId: "i-2",
          previous: { title: "Old", body: "Body", app: "agents" },
          label: "editing i-2",
        },
        store,
      ),
    ).toEqual({ message: "Undid editing i-2", focusIssueId: "i-2" });

    expect(
      await applyIssueUndo(
        { kind: "blocker", issueId: "i-1", blockerId: "i-blk", action: "remove", label: "blocking i-1" },
        store,
      ),
    ).toEqual({ message: "Undid blocking i-1", focusIssueId: "i-1" });

    // Repeating a remove when blocker is already absent is a safe no-op.
    expect(
      await applyIssueUndo(
        { kind: "blocker", issueId: "i-1", blockerId: "i-blk", action: "remove", label: "blocking i-1" },
        store,
      ),
    ).toEqual({ message: "Undid blocking i-1", focusIssueId: "i-1" });

    expect(
      await applyIssueUndo(
        { kind: "blocker", issueId: "i-1", blockerId: "i-blk", action: "add", label: "unblocking i-1" },
        store,
      ),
    ).toEqual({ message: "Undid unblocking i-1", focusIssueId: "i-1" });

    expect(
      await applyIssueUndo(
        { kind: "copy", copyId: "agents.foo", previousStatus: "draft", label: "approving copy agents.foo" },
        store,
      ),
    ).toEqual({ message: "Undid approving copy agents.foo", focusCopyId: "agents.foo" });

    expect(calls).toEqual([
      "status:i-1:verify",
      "edit:i-2:Old:Body:agents",
      "blocker:i-1:removed:i-blk",
      "blocker:i-1:added:i-blk",
      "copy:agents.foo:draft",
    ]);
  });

  it("preserves verifiedCommit when undoing a closed or rejected verify issue", async () => {
    const ops: IssueOp[] = [
      {
        opId: "op-1",
        at: "2026-11-28T00:00:00Z",
        actor: "vin",
        device: "photon",
        issueId: "i-1",
        type: "create",
        title: "Verify me",
        app: "agents",
      },
      {
        opId: "op-2",
        at: "2026-11-28T00:01:00Z",
        actor: "agent",
        device: "photon",
        issueId: "i-1",
        type: "update",
        status: "verify",
        commit: "aaaaaaa",
      },
      {
        opId: "op-3",
        at: "2026-11-28T00:02:00Z",
        actor: "vin",
        device: "agents-ui",
        issueId: "i-1",
        type: "update",
        status: "closed",
      },
    ];
    const { store, calls } = createFakeStore();
    const realStore: IssueUndoStore = {
      ...store,
      setStatus: (id, status, options) => {
        ops.push({
          opId: "op-4",
          at: "2026-11-28T00:03:00Z",
          actor: "vin",
          device: "agents-ui",
          issueId: id,
          type: "update",
          status,
          ...(options?.commit ? { commit: options.commit } : {}),
        });
        return store.setStatus(id, status, options);
      },
    };

    await applyIssueUndo(
      {
        kind: "status",
        issueId: "i-1",
        previousStatus: "verify",
        verifiedCommit: "aaaaaaa",
        label: "closing i-1",
      },
      realStore,
    );

    expect(calls).toEqual(["status:i-1:verify:aaaaaaa"]);
    const restored = projectIssues(ops).get("i-1");
    expect(restored?.status).toBe("verify");
    expect(restored?.verifiedCommit).toBe("aaaaaaa");
    expect(restored?.verifications?.at(-1)?.commit).toBe("aaaaaaa");
  });
});
