import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseWorktreePorcelain, planWorktreePrune, type WorktreeEntry } from "./worktree-prune.ts";

void describe("parseWorktreePorcelain", () => {
  void it("parses linked, locked, detached, and prunable entries", () => {
    const sample = [
      "worktree /repo/main",
      "HEAD 11111111",
      "branch refs/heads/main",
      "",
      "worktree /repo/wt-merged",
      "HEAD 22222222",
      "branch refs/heads/feat/done",
      "",
      "worktree /repo/wt-locked",
      "HEAD 33333333",
      "detached",
      "locked in use",
      "",
      "worktree /repo/wt-gone",
      "HEAD 44444444",
      "branch refs/heads/feat/old",
      "prunable gitdir file points to non-existent location",
    ].join("\n");

    const parsed = parseWorktreePorcelain(sample);
    assert.equal(parsed.length, 4);
    const [main, done, locked, gone] = parsed;
    assert.ok(main && done && locked && gone);
    assert.equal(main.branch, "main");
    assert.equal(done.branch, "feat/done");
    assert.equal(locked.branch, null);
    assert.equal(locked.locked, true);
    assert.equal(gone.prunable, true);
  });
});

void describe("planWorktreePrune", () => {
  void it("selects only clean merged linked worktrees and merged orphan branches", () => {
    const worktrees: WorktreeEntry[] = [
      { path: "/repo/main", head: "a", branch: "main", locked: false, bare: false, prunable: false },
      { path: "/repo/wt-current", head: "b", branch: "feat/current", locked: false, bare: false, prunable: false },
      { path: "/repo/wt-merged", head: "c", branch: "feat/merged", locked: false, bare: false, prunable: false },
      { path: "/repo/wt-dirty", head: "d", branch: "feat/dirty", locked: false, bare: false, prunable: false },
      { path: "/repo/wt-unmerged", head: "e", branch: "feat/wip", locked: false, bare: false, prunable: false },
      { path: "/repo/wt-locked", head: "f", branch: "feat/locked", locked: true, bare: false, prunable: false },
      {
        path: "/home/u/.t3/worktrees/repo/wt-t3",
        head: "g",
        branch: "t3/planning",
        locked: false,
        bare: false,
        prunable: false,
      },
    ];
    const merged = new Set([
      "main",
      "feat/current",
      "feat/merged",
      "feat/dirty",
      "feat/locked",
      "t3/planning",
      "feat/orphan",
    ]);
    const dirty = new Set(["/repo/wt-dirty"]);

    const plan = planWorktreePrune({
      worktrees,
      branches: [
        "main",
        "feat/current",
        "feat/merged",
        "feat/dirty",
        "feat/wip",
        "feat/locked",
        "t3/planning",
        "feat/orphan",
      ],
      mainPath: "/repo/main",
      currentPath: "/repo/wt-current",
      baseRef: "main",
      isMerged: (b) => merged.has(b),
      isDirty: (p) => dirty.has(p),
    });

    assert.deepEqual(
      plan.removeWorktrees.map((w) => w.branch),
      ["feat/merged"],
    );
    assert.deepEqual(plan.deleteBranches, ["feat/merged", "feat/orphan"]);
    assert.deepEqual(
      plan.skippedWorktrees.map((s) => [s.entry.branch, s.reason]),
      [
        ["main", "main checkout"],
        ["feat/current", "current worktree"],
        ["feat/dirty", "uncommitted changes"],
        ["feat/wip", "not merged into main"],
        ["feat/locked", "locked"],
        ["t3/planning", "T3-managed worktree (pass --include-t3 to include)"],
      ],
    );
  });
});
