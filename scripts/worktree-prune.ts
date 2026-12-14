#!/usr/bin/env node
// Safe worktree and merged-branch cleanup (`pnpm worktree:prune [--apply] [--base main]`).
// Dry-run by default: lists clean linked worktrees and orphan local branches whose tips are
// already merged into the base ref, while skipping main, current, dirty, locked, or unmerged items.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export interface WorktreeEntry {
  readonly path: string;
  readonly head: string;
  readonly branch: string | null;
  readonly locked: boolean;
  readonly bare: boolean;
  readonly prunable: boolean;
}

export interface PrunePlan {
  readonly removeWorktrees: readonly WorktreeEntry[];
  readonly skippedWorktrees: readonly { readonly entry: WorktreeEntry; readonly reason: string }[];
  readonly deleteBranches: readonly string[];
}

export interface PlanInput {
  readonly worktrees: readonly WorktreeEntry[];
  readonly branches: readonly string[];
  readonly mainPath: string;
  readonly currentPath: string;
  readonly baseRef: string;
  readonly includeT3?: boolean | undefined;
  readonly isMerged: (branch: string) => boolean;
  readonly isDirty: (worktreePath: string) => boolean;
}

const PROTECTED_BRANCHES = new Set(["main", "master"]);

function isT3ManagedWorktree(worktreePath: string): boolean {
  return /(?:^|\/)\.t3\/worktrees(?:\/|$)/.test(worktreePath.replaceAll("\\", "/"));
}

export function parseWorktreePorcelain(output: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  for (const rawBlock of output.trim().split(/\n\n+/)) {
    const lines = rawBlock.split("\n").filter(Boolean);
    let path = "";
    let head = "";
    let branch: string | null = null;
    let locked = false;
    let bare = false;
    let prunable = false;
    for (const line of lines) {
      if (line.startsWith("worktree ")) path = line.slice("worktree ".length).trim();
      else if (line.startsWith("HEAD ")) head = line.slice("HEAD ".length).trim();
      else if (line.startsWith("branch refs/heads/")) branch = line.slice("branch refs/heads/".length).trim();
      else if (line === "locked" || line.startsWith("locked ")) locked = true;
      else if (line === "bare") bare = true;
      else if (line === "prunable" || line.startsWith("prunable ")) prunable = true;
    }
    if (path) entries.push({ path, head, branch, locked, bare, prunable });
  }
  return entries;
}

export function planWorktreePrune(input: PlanInput): PrunePlan {
  const mainNorm = resolve(input.mainPath);
  const currentNorm = resolve(input.currentPath);
  const removeWorktrees: WorktreeEntry[] = [];
  const skippedWorktrees: { entry: WorktreeEntry; reason: string }[] = [];
  const keptBranches = new Set<string>();

  for (const entry of input.worktrees) {
    const norm = resolve(entry.path);
    const keep = (reason: string): void => {
      skippedWorktrees.push({ entry, reason });
      if (entry.branch) keptBranches.add(entry.branch);
    };
    if (norm === mainNorm) {
      keep("main checkout");
    } else if (norm === currentNorm) {
      keep("current worktree");
    } else if (entry.bare) {
      keep("bare");
    } else if (entry.locked) {
      keep("locked");
    } else if (entry.prunable) {
      keep("missing on disk (run git worktree prune)");
    } else if (!input.includeT3 && isT3ManagedWorktree(entry.path)) {
      keep("T3-managed worktree (pass --include-t3 to include)");
    } else if (!entry.branch) {
      keep("detached HEAD");
    } else if (PROTECTED_BRANCHES.has(entry.branch) || entry.branch === input.baseRef) {
      keep("protected branch");
    } else if (input.isDirty(entry.path)) {
      keep("uncommitted changes");
    } else if (!input.isMerged(entry.branch)) {
      keep(`not merged into ${input.baseRef}`);
    } else {
      removeWorktrees.push(entry);
    }
  }

  const deleteBranches = input.branches.filter(
    (b) => !PROTECTED_BRANCHES.has(b) && b !== input.baseRef && !keptBranches.has(b) && input.isMerged(b),
  );

  return { removeWorktrees, skippedWorktrees, deleteBranches };
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function gitOk(cwd: string, args: readonly string[]): boolean {
  try {
    execFileSync("git", args, { cwd, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function parseCli(argv: readonly string[]): {
  readonly apply: boolean;
  readonly includeT3: boolean;
  readonly baseRef: string;
} {
  const baseIdx = argv.indexOf("--base");
  const baseRef = baseIdx >= 0 && argv[baseIdx + 1] ? (argv[baseIdx + 1] ?? "main") : "main";
  return { apply: argv.includes("--apply"), includeT3: argv.includes("--include-t3"), baseRef };
}

function main(): number {
  const { apply, includeT3, baseRef } = parseCli(process.argv.slice(2));
  const root = resolve(import.meta.dirname, "..");
  if (!gitOk(root, ["rev-parse", "--verify", `${baseRef}^{commit}`])) {
    console.error(`Unknown base ref: ${baseRef}`);
    return 1;
  }
  const worktrees = parseWorktreePorcelain(git(root, ["worktree", "list", "--porcelain"]));
  const mainPath = worktrees[0]?.path ?? root;
  const branches = git(root, ["for-each-ref", "--format=%(refname:short)", "refs/heads/"])
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

  const plan = planWorktreePrune({
    worktrees,
    branches,
    mainPath,
    currentPath: root,
    baseRef,
    includeT3,
    isMerged: (branch) => gitOk(root, ["merge-base", "--is-ancestor", `refs/heads/${branch}`, baseRef]),
    isDirty: (wtPath) => {
      if (!existsSync(wtPath)) return false;
      return git(wtPath, ["status", "--porcelain", "--ignore-submodules=dirty"]).trim().length > 0;
    },
  });

  const mode = apply ? "APPLY" : "DRY RUN";
  console.log(
    `[${mode}] base=${baseRef} (${String(worktrees.length)} worktrees, ${String(branches.length)} local branches)`,
  );
  console.log(`\nMerged clean worktrees to remove (${String(plan.removeWorktrees.length)}):`);
  for (const wt of plan.removeWorktrees) console.log(`  - ${wt.branch ?? "(detached)"}  ${wt.path}`);
  console.log(`\nMerged branches to delete (${String(plan.deleteBranches.length)}):`);
  for (const b of plan.deleteBranches) console.log(`  - ${b}`);
  console.log(`\nKept worktrees (${String(plan.skippedWorktrees.length)}):`);
  for (const { entry, reason } of plan.skippedWorktrees) {
    console.log(`  - ${entry.branch ?? "(detached)"}  [${reason}]  ${entry.path}`);
  }

  if (!apply) {
    if (plan.removeWorktrees.length > 0 || plan.deleteBranches.length > 0) {
      console.log("\nRe-run with --apply to remove these merged worktrees and branches.");
    }
    return 0;
  }

  for (const wt of plan.removeWorktrees) {
    console.log(`Removing worktree ${wt.path}...`);
    git(root, ["worktree", "remove", wt.path]);
  }
  git(root, ["worktree", "prune"]);
  for (const branch of plan.deleteBranches) {
    console.log(`Deleting merged branch ${branch}...`);
    git(root, ["branch", "-d", branch]);
  }
  return 0;
}

if (process.argv[1] === import.meta.filename) {
  process.exitCode = main();
}
