import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanWakes } from "./scan.js";

// Integration smoke: real temp vault on disk, exercises the frontmatter parser + fs walk.
describe("scanWakes (integration)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "na-scan-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("finds notes with a wake, across subfolders, ignoring the rest", async () => {
    await writeFile(join(dir, "daily.md"), "# no frontmatter\n");
    await writeFile(join(dir, "shave.md"), "---\nwake: 2026-07-13T09:00\n---\n# shave\n");
    await mkdir(join(dir, "specs"), { recursive: true });
    await writeFile(join(dir, "specs", "review.md"), "---\nwake: 2026-07-14T18:00\ntags: x\n---\n");
    await mkdir(join(dir, ".obsidian"), { recursive: true });
    await writeFile(join(dir, ".obsidian", "cfg.md"), "---\nwake: 2020-01-01\n---\n");

    const notes = await scanWakes(dir);
    const byPath = Object.fromEntries(notes.map((n) => [n.path, n.wakeRaw]));

    expect(notes).toHaveLength(2);
    expect(byPath["shave.md"]).toBe("2026-07-13T09:00");
    expect(byPath["specs/review.md"]).toBe("2026-07-14T18:00");
    expect(byPath["daily.md"]).toBeUndefined();
    expect(Object.keys(byPath).some((p) => p.includes(".obsidian"))).toBe(false);
  });

  it("returns [] for an empty vault", async () => {
    expect(await scanWakes(dir)).toEqual([]);
  });
});
