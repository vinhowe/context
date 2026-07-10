import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { RunRecord } from "@note-agent/shared";
import { config } from "./config.js";

const runsDir = join(config.dataDir, "runs");
const snapsDir = join(config.dataDir, "baselines");

/**
 * Flat append-forever store: one JSON file per run, keyed by id. Kept in memory
 * for fast listing. Storage is trivial (a few KB/run) so we never prune.
 */
export class RunStore {
  private runs = new Map<string, RunRecord>();

  async init(): Promise<void> {
    await mkdir(runsDir, { recursive: true });
    await mkdir(snapsDir, { recursive: true });
    const files = await readdir(runsDir).catch(() => []);
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      try {
        const rec = JSON.parse(await readFile(join(runsDir, f), "utf8")) as RunRecord;
        this.runs.set(rec.id, rec);
      } catch {
        // skip corrupt record
      }
    }
  }

  get(id: string): RunRecord | undefined {
    return this.runs.get(id);
  }

  /** Most recent first. */
  list(limit = 100): RunRecord[] {
    return [...this.runs.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async save(rec: RunRecord): Promise<void> {
    rec.updatedAt = new Date().toISOString();
    this.runs.set(rec.id, rec);
    await writeFile(join(runsDir, `${rec.id}.json`), JSON.stringify(rec, null, 2), "utf8");
  }

  /** The note's pre-image for a run, stored durably so retry/revert survive restarts. */
  async saveBaseline(runId: string, content: string): Promise<void> {
    await writeFile(join(snapsDir, `${runId}.md`), content, "utf8");
  }

  async loadBaseline(runId: string): Promise<string | null> {
    try {
      return await readFile(join(snapsDir, `${runId}.md`), "utf8");
    } catch {
      return null;
    }
  }
}
