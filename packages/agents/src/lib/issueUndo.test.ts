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
    setStatus: (id, status) => {
      calls.push(`status:${id}:${status}`);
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
});
