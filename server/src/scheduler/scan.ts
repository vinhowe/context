// IO: walk a vault directory and collect every note carrying a `wake:` frontmatter
// value. Thin and side-effect-free-ish (reads only); the pure decision lives in plan.ts.

import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { readFrontmatter } from "./frontmatter.js";
import type { WakeNote } from "./plan.js";

const IGNORE_DIRS = new Set([".obsidian", ".git", ".trash", "node_modules"]);

async function walk(dir: string, root: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") && e.isDirectory()) continue;
    if (e.isDirectory()) {
      if (IGNORE_DIRS.has(e.name)) continue;
      await walk(join(dir, e.name), root, out);
    } else if (e.isFile() && e.name.endsWith(".md")) {
      out.push(join(dir, e.name));
    }
  }
}

/** Scan the vault for notes with a `wake:` frontmatter key. Vault-relative paths. */
export async function scanWakes(vaultDir: string): Promise<WakeNote[]> {
  const files: string[] = [];
  await walk(vaultDir, vaultDir, files);
  const notes: WakeNote[] = [];
  for (const abs of files) {
    let content: string;
    try {
      content = await readFile(abs, "utf8");
    } catch {
      continue;
    }
    const fm = readFrontmatter(content);
    if (fm.wake) {
      notes.push({ path: relative(vaultDir, abs), wakeRaw: fm.wake });
    }
  }
  return notes;
}
