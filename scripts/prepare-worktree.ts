#!/usr/bin/env node
// Configures git hooks and hydrates the read-only `vendor/t3code` submodule inside linked worktrees
// by borrowing the main checkout's local git objects and node_modules (zero network, clean git status).
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SUBMODULE_REL = "vendor/t3code";
const T3_PACKAGES = ["client-runtime", "contracts", "shared", "ssh"] as const;

function git(cwd: string, args: readonly string[]): string | null {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

// Older checks used a file where the Prettier CLI needs a directory.
// Existing worktrees can run a check before their next install.
export function clearLegacyPrettierCache(): void {
  const cache = join(ROOT, "node_modules/.cache/prettier");
  if (lstatSync(cache, { throwIfNoEntry: false })?.isFile()) rmSync(cache, { force: true });
}

function configureHooks(): void {
  if (git(ROOT, ["rev-parse", "--git-dir"])) {
    git(ROOT, ["config", "core.hooksPath", ".githooks"]);
  }
}

function mainCheckoutRoot(): string | null {
  const gitDir = git(ROOT, ["rev-parse", "--path-format=absolute", "--git-dir"]);
  const commonDir = git(ROOT, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!gitDir || !commonDir || gitDir === commonDir) return null;
  return dirname(commonDir);
}

function pinnedSubmoduleSha(): string | null {
  const line = git(ROOT, ["ls-tree", "HEAD", SUBMODULE_REL]);
  const match = line ? /^160000 commit ([0-9a-f]{40})\t/.exec(line) : null;
  return match?.[1] ?? null;
}

function vendorLockfilesMatch(sourceT3: string, targetT3: string): boolean {
  const srcLock = join(sourceT3, "pnpm-lock.yaml");
  const dstLock = join(targetT3, "pnpm-lock.yaml");
  if (!existsSync(srcLock) || !existsSync(dstLock)) return false;
  return readFileSync(srcLock).equals(readFileSync(dstLock));
}

function isSymlinkInto(linkPath: string, rootDir: string): boolean {
  try {
    if (!lstatSync(linkPath).isSymbolicLink()) return false;
    const resolvedTarget = resolve(dirname(linkPath), readlinkSync(linkPath));
    const resolvedRoot = resolve(rootDir);
    return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(`${resolvedRoot}/`);
  } catch {
    return false;
  }
}

/**
 * Borrow `vendor/t3code` `node_modules` via symlinks ONLY when the worktree's `pnpm-lock.yaml`
 * matches the main checkout's; when lockfiles diverge (e.g. bumping T3 in a worktree), remove
 * stale symlinks pointing into the main checkout so installs stay isolated to the worktree.
 */
export function syncVendorNodeModules(sourceT3: string, targetT3: string): "linked" | "detached" {
  const pairs: [string, string][] = [
    [join(sourceT3, "node_modules"), join(targetT3, "node_modules")],
    ...T3_PACKAGES.map((pkg): [string, string] => [
      join(sourceT3, "packages", pkg, "node_modules"),
      join(targetT3, "packages", pkg, "node_modules"),
    ]),
  ];
  if (!vendorLockfilesMatch(sourceT3, targetT3)) {
    for (const [, dst] of pairs) {
      if (isSymlinkInto(dst, sourceT3)) unlinkSync(dst);
    }
    return "detached";
  }
  for (const [src, dst] of pairs) {
    if (existsSync(src) && !existsSync(dst)) {
      symlinkSync(src, dst, "dir");
    }
  }
  return "linked";
}

function hydrateSubmoduleInWorktree(): void {
  const targetT3 = join(ROOT, SUBMODULE_REL);
  const mainRoot = mainCheckoutRoot();
  if (!mainRoot) return;
  const sourceT3 = join(mainRoot, SUBMODULE_REL);
  if (!existsSync(join(sourceT3, "tsconfig.base.json"))) return;

  if (existsSync(join(targetT3, "tsconfig.base.json"))) {
    syncVendorNodeModules(sourceT3, targetT3);
    return;
  }

  const sha = pinnedSubmoduleSha();
  if (!sha) return;
  if (existsSync(targetT3) && readdirSync(targetT3).length > 0) return;
  rmSync(targetT3, { recursive: true, force: true });

  if (git(ROOT, ["clone", "--shared", "--no-checkout", sourceT3, targetT3]) === null) return;
  if (git(targetT3, ["checkout", "--detach", "--quiet", sha]) === null) return;
  syncVendorNodeModules(sourceT3, targetT3);
  rmSync(join(ROOT, "node_modules/.cache/eslint"), { recursive: true, force: true });
}

// wasm-bindgen writes into pkg in place. Seed a private copy once, including
// when upgrading a linked worktree that previously borrowed main's directory.
function seedWasmPkgInWorktree(): void {
  const mainRoot = mainCheckoutRoot();
  if (!mainRoot) return;
  const srcPkg = join(mainRoot, "crates/canvas-wasm/pkg");
  const dstPkg = join(ROOT, "crates/canvas-wasm/pkg");
  const existing = lstatSync(dstPkg, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isSymbolicLink() || resolve(dirname(dstPkg), readlinkSync(dstPkg)) !== srcPkg) return;
    unlinkSync(dstPkg);
  }
  if (existsSync(join(srcPkg, "canvas_wasm_bg.wasm"))) {
    cpSync(srcPkg, dstPkg, { recursive: true, dereference: true, force: false });
  }
}

function linkCargoTargetInWorktree(): void {
  if (!mainCheckoutRoot()) return;
  const dstTarget = join(ROOT, "target");
  try {
    lstatSync(dstTarget);
    return;
  } catch {
    // Missing: link to a single shared worktree Cargo target dir (isolated from main's target/).
  }
  const envTarget = process.env.CARGO_TARGET_DIR?.trim();
  const sharedTarget = envTarget?.length ? envTarget : join(homedir(), ".cache/note-agent-worktree-target");
  mkdirSync(sharedTarget, { recursive: true });
  symlinkSync(sharedTarget, dstTarget, "dir");
}

if (process.argv[1] === import.meta.filename) {
  clearLegacyPrettierCache();
  configureHooks();
  hydrateSubmoduleInWorktree();
  seedWasmPkgInWorktree();
  linkCargoTargetInWorktree();
}
