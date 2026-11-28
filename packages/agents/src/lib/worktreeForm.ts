/**
 * Pure worktree and branch selection helpers for the new-thread form.
 *
 * When a project is a Git repository, threads can run in the current checkout or in a new worktree
 * branched off any ref. In worktree mode T3 creates and names the branch automatically from the
 * initial prompt and runs any project worktree setup scripts.
 */
import type { ServerConfig } from "@t3tools/contracts";

import type { PickerItem } from "../keys/picker";
import { copy, type Text } from "./copy";
import type { Project, VcsRef, WorkspaceStrategy } from "./t3";

export type WorkspaceMode = "local" | "worktree";

export function isWorkspaceMode(value: string | undefined): value is WorkspaceMode {
  return value === "local" || value === "worktree";
}

/** The project's configured default mode, falling back to the server default, then local. */
export function defaultWorkspaceMode(project: Project | undefined, config: ServerConfig | null): WorkspaceMode {
  const override = project ? config?.settings.projectSettingsOverrides[project.id]?.defaultThreadEnvMode : undefined;
  return override ?? project?.defaultThreadEnvMode ?? config?.settings.defaultThreadEnvMode ?? "local";
}

/** Whether new worktrees on this project should fetch and branch from the remote ref. */
export function worktreesStartFromOrigin(project: Project | undefined, config: ServerConfig | null): boolean {
  const override = project
    ? config?.settings.projectSettingsOverrides[project.id]?.newWorktreesStartFromOrigin
    : undefined;
  return override ?? config?.settings.newWorktreesStartFromOrigin ?? false;
}

/** Default base ref for a new worktree: default branch, else current branch, else first listed. */
export function resolveDefaultBaseRef(refs: readonly VcsRef[]): string {
  return (refs.find((ref) => ref.isDefault) ?? refs.find((ref) => ref.current) ?? refs[0])?.name ?? "";
}

function refRank(ref: VcsRef): number {
  if (ref.isDefault) return 0;
  if (ref.current) return 1;
  if (ref.isRemote === true) return 3;
  return 2;
}

/** Orders refs for the branch picker: default, current, local branches, then remote branches. */
export function orderBranchRefs(refs: readonly VcsRef[]): VcsRef[] {
  return refs.toSorted((a, b) => refRank(a) - refRank(b) || a.name.localeCompare(b.name));
}

export function workspaceModeItems(refs: readonly VcsRef[]): PickerItem[] {
  const current = refs.find((ref) => ref.current)?.name;
  return [
    {
      value: "local",
      label: copy("agents.workspace.local"),
      ...(current ? { detail: current } : {}),
    },
    {
      value: "worktree",
      label: copy("agents.workspace.worktree"),
      detail: copy("agents.workspace.worktree_detail"),
    },
  ];
}

function branchDetail(ref: VcsRef): Text | undefined {
  if (ref.isDefault && ref.current) return copy("agents.branch.default_current");
  if (ref.isDefault) return copy("agents.branch.default");
  if (ref.current) return copy("agents.branch.current");
  if (ref.isRemote === true) return copy("agents.branch.remote");
  if (ref.worktreePath !== null) return copy("agents.branch.worktree");
  return undefined;
}

export function branchItems(refs: readonly VcsRef[]): PickerItem[] {
  return orderBranchRefs(refs).map((ref) => {
    const detail = branchDetail(ref);
    return {
      value: ref.name,
      label: ref.name,
      ...(detail ? { detail } : {}),
    };
  });
}

/** Builds the T3 launch workspace strategy from the form's current selections. */
export function buildWorkspaceStrategy(input: {
  readonly mode: WorkspaceMode;
  readonly isRepo: boolean;
  readonly baseRef: string;
  readonly refs: readonly VcsRef[];
  readonly startFromOrigin: boolean;
  readonly hasPrimaryRemote: boolean;
}): WorkspaceStrategy {
  if (!input.isRepo || input.mode !== "worktree" || !input.baseRef) return { type: "root" };
  const selected = input.refs.find((ref) => ref.name === input.baseRef);
  const fromOrigin = input.startFromOrigin && input.hasPrimaryRemote && selected?.isRemote !== true;
  return {
    type: "worktree",
    baseRef: input.baseRef,
    ...(fromOrigin ? { startFromOrigin: true } : {}),
  };
}
