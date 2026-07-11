// Multi-file diff support for scheduled runs (which may edit any note the spec directs).
// A scheduled run snapshots the vault's markdown before firing, then compares after to
// produce a combined diff + the before-images of changed files (for revert).

import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createTwoFilesPatch } from "diff";

const IGNORE_DIRS = new Set([".obsidian", ".git", ".trash", "node_modules"]);

/** Read every markdown file's content, keyed by vault-relative path. */
export async function snapshotMd(vaultDir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const files: string[] = [];
  await walk(vaultDir, files);
  for (const abs of files) {
    try {
      out.set(relative(vaultDir, abs), await readFile(abs, "utf8"));
    } catch {
      /* skip */
    }
  }
  return out;
}

async function walk(dir: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (e.name.startsWith(".") || IGNORE_DIRS.has(e.name)) continue;
      await walk(join(dir, e.name), out);
    } else if (e.isFile() && e.name.endsWith(".md")) {
      out.push(join(dir, e.name));
    }
  }
}

export interface FileChange {
  path: string; // vault-relative
  before: string; // "" for a newly created file
  after: string; // "" for a deleted file
}

/** Pure: diff two vault snapshots into the set of changed files. */
export function changedFiles(before: Map<string, string>, after: Map<string, string>): FileChange[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  const changes: FileChange[] = [];
  for (const path of paths) {
    const b = before.get(path) ?? "";
    const a = after.get(path) ?? "";
    if (b !== a) changes.push({ path, before: b, after: a });
  }
  changes.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  return changes;
}

/** Pure: a combined unified diff across all changed files. */
export function combinedDiff(changes: FileChange[]): string {
  return changes
    .map((c) => createTwoFilesPatch(c.path, c.path, c.before, c.after, "before", "after"))
    .join("\n");
}
