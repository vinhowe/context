import { describe, expect, it } from "vitest";
import type { ProjectId, ServerConfig } from "@t3tools/contracts";

import { plain } from "./copy";
import type { Project, VcsRef } from "./t3";
import {
  branchItems,
  buildWorkspaceStrategy,
  defaultWorkspaceMode,
  orderBranchRefs,
  resolveDefaultBaseRef,
  workspaceModeItems,
  worktreesStartFromOrigin,
} from "./worktreeForm";

const ref = (name: string, overrides: Partial<VcsRef> = {}): VcsRef => ({
  name,
  current: false,
  isDefault: false,
  worktreePath: null,
  ...overrides,
});

describe("worktreeForm", () => {
  it("resolves default base ref: default, then current, then first", () => {
    expect(resolveDefaultBaseRef([ref("feat"), ref("main", { isDefault: true }), ref("dev", { current: true })])).toBe(
      "main",
    );
    expect(resolveDefaultBaseRef([ref("feat"), ref("dev", { current: true })])).toBe("dev");
    expect(resolveDefaultBaseRef([ref("feat"), ref("beta")])).toBe("feat");
    expect(resolveDefaultBaseRef([])).toBe("");
  });

  it("orders branches default, current, local alphabetical, then remote alphabetical", () => {
    const ordered = orderBranchRefs([
      ref("origin/main", { isRemote: true }),
      ref("zeta"),
      ref("alpha"),
      ref("origin/alpha", { isRemote: true }),
      ref("wip", { current: true }),
      ref("main", { isDefault: true }),
    ]);
    expect(ordered.map((entry) => entry.name)).toEqual(["main", "wip", "alpha", "zeta", "origin/alpha", "origin/main"]);
  });

  it("formats workspace mode items with current branch and auto-named hint", () => {
    const items = workspaceModeItems([ref("main", { isDefault: true, current: true })]);
    expect(items.map((item) => item.value)).toEqual(["local", "worktree"]);
    expect(items[0]?.detail).toBe("main");
    expect(plain(items[1]?.detail ?? "")).toContain("branch");
  });

  it("labels branch picker items without centered dots", () => {
    const items = branchItems([
      ref("main", { isDefault: true, current: true }),
      ref("feat/a", { worktreePath: "/tmp/wt" }),
      ref("origin/main", { isRemote: true }),
    ]);
    expect(plain(items[0]?.detail ?? "")).toBe("default, current");
    expect(plain(items[1]?.detail ?? "")).toBe("worktree");
    expect(plain(items[2]?.detail ?? "")).toBe("remote");
  });

  it("builds root vs worktree strategies and honors startFromOrigin only for local refs with a remote", () => {
    const refs = [ref("main", { isDefault: true }), ref("origin/main", { isRemote: true })];
    expect(
      buildWorkspaceStrategy({
        mode: "local",
        isRepo: true,
        baseRef: "main",
        refs,
        startFromOrigin: true,
        hasPrimaryRemote: true,
      }),
    ).toEqual({ type: "root" });

    expect(
      buildWorkspaceStrategy({
        mode: "worktree",
        isRepo: false,
        baseRef: "main",
        refs,
        startFromOrigin: true,
        hasPrimaryRemote: true,
      }),
    ).toEqual({ type: "root" });

    expect(
      buildWorkspaceStrategy({
        mode: "worktree",
        isRepo: true,
        baseRef: "main",
        refs,
        startFromOrigin: true,
        hasPrimaryRemote: true,
      }),
    ).toEqual({ type: "worktree", baseRef: "main", startFromOrigin: true });

    expect(
      buildWorkspaceStrategy({
        mode: "worktree",
        isRepo: true,
        baseRef: "main",
        refs,
        startFromOrigin: true,
        hasPrimaryRemote: false,
      }),
    ).toEqual({ type: "worktree", baseRef: "main" });

    expect(
      buildWorkspaceStrategy({
        mode: "worktree",
        isRepo: true,
        baseRef: "origin/main",
        refs,
        startFromOrigin: true,
        hasPrimaryRemote: true,
      }),
    ).toEqual({ type: "worktree", baseRef: "origin/main" });
  });

  it("resolves project override, project default, and server default for workspace settings", () => {
    const project = { id: "proj-1" as ProjectId, defaultThreadEnvMode: "worktree" } as Project;
    const config = {
      settings: {
        defaultThreadEnvMode: "local",
        newWorktreesStartFromOrigin: true,
        projectSettingsOverrides: {
          "proj-1": { defaultThreadEnvMode: "local", newWorktreesStartFromOrigin: false },
        },
      },
    } as unknown as ServerConfig;

    expect(defaultWorkspaceMode(project, config)).toBe("local");
    expect(worktreesStartFromOrigin(project, config)).toBe(false);
    expect(defaultWorkspaceMode(project, null)).toBe("worktree");
    expect(worktreesStartFromOrigin(undefined, config)).toBe(true);
  });
});
