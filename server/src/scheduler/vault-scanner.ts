// mtime-cached vault scan: only re-reads a note's frontmatter when its file changed.
// The naive full read is the interpret-first fallback; this keeps a tick cheap without
// yet needing a live fs-watcher index. The pure planner is unaffected either way.

import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { readFrontmatter } from "./frontmatter.js";
import type { WakeNote } from "./plan.js";

const IGNORE_DIRS = new Set([".obsidian", ".git", ".trash", "node_modules"]);

export class VaultScanner {
  private cache = new Map<string, { mtimeMs: number; wake: string | null }>();

  constructor(private vaultDir: string) {}

  async scan(): Promise<WakeNote[]> {
    const files: string[] = [];
    await this.walk(this.vaultDir, files);
    const seen = new Set<string>();
    const notes: WakeNote[] = [];
    for (const abs of files) {
      seen.add(abs);
      let mtimeMs: number;
      try {
        mtimeMs = (await stat(abs)).mtimeMs;
      } catch {
        continue;
      }
      let entry = this.cache.get(abs);
      if (!entry || entry.mtimeMs !== mtimeMs) {
        let wake: string | null = null;
        try {
          wake = readFrontmatter(await readFile(abs, "utf8")).wake ?? null;
        } catch {
          wake = null;
        }
        entry = { mtimeMs, wake };
        this.cache.set(abs, entry);
      }
      if (entry.wake) notes.push({ path: relative(this.vaultDir, abs), wakeRaw: entry.wake });
    }
    // evict deleted files
    for (const key of this.cache.keys()) if (!seen.has(key)) this.cache.delete(key);
    return notes;
  }

  private async walk(dir: string, out: string[]): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (e.name.startsWith(".") || IGNORE_DIRS.has(e.name)) continue;
        await this.walk(join(dir, e.name), out);
      } else if (e.isFile() && e.name.endsWith(".md")) {
        out.push(join(dir, e.name));
      }
    }
  }
}
