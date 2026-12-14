import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { mkDiskTempDir } from "./disk-tmp.ts";

void test("worktree setup migrates legacy Prettier and WASM paths and preserves current caches and builds", (t) => {
  const { dir, cleanup } = mkDiskTempDir("prepare-worktree-");
  t.after(cleanup);
  const main = join(dir, "main");
  const linked = join(dir, "linked");
  const pkg = "crates/canvas-wasm/pkg";
  const binary = "canvas_wasm_bg.wasm";
  const src = join(main, pkg);
  const dst = join(linked, pkg);
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, binary), "main");
  writeFileSync(join(main, "crates/canvas-wasm/Cargo.toml"), "");
  writeFileSync(join(main, ".gitignore"), pkg + "/\ntarget\nnode_modules/\n");
  mkdirSync(join(main, "scripts"));
  copyFileSync(join(import.meta.dirname, "prepare-worktree.ts"), join(main, "scripts/prepare-worktree.ts"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: main, encoding: "utf8" });
  git("init", "-q");
  git("add", ".");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-qm",
    "seed",
  );
  git("worktree", "add", "-q", "--detach", linked);
  const prepare = () =>
    execFileSync(process.execPath, ["scripts/prepare-worktree.ts"], {
      cwd: linked,
      env: { ...process.env, CARGO_TARGET_DIR: join(dir, "target") },
    });
  const oldCache = join(linked, "node_modules/.cache/prettier");
  mkdirSync(join(linked, "node_modules/.cache"), { recursive: true });
  writeFileSync(oldCache, "old cache");
  prepare();
  assert.equal(lstatSync(oldCache, { throwIfNoEntry: false }), undefined);
  mkdirSync(oldCache);
  writeFileSync(join(oldCache, ".prettier-cache"), "current cache");
  assert.equal(lstatSync(dst).isDirectory(), true);
  assert.equal(git("-C", linked, "status", "--porcelain"), "");
  rmSync(dst, { recursive: true });
  symlinkSync(src, dst, "dir");
  prepare();
  assert.equal(readFileSync(join(dst, binary), "utf8"), "main");
  writeFileSync(join(dst, binary), "linked");
  prepare();
  assert.equal(readFileSync(join(oldCache, ".prettier-cache"), "utf8"), "current cache");
  assert.equal(readFileSync(join(src, binary), "utf8"), "main");
  assert.equal(readFileSync(join(dst, binary), "utf8"), "linked");
});
