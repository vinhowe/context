import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureDailyNote,
  renderDailyTemplate,
  shiftDay,
  isDailyNoteRel,
  DAILY_TEMPLATE_REL,
} from "./daily-note.js";
import { isSelfWrite, contentSha } from "./self-writes.js";

describe("renderDailyTemplate", () => {
  const date = "2026-08-28"; // a Friday
  it("substitutes Obsidian-compatible variables", () => {
    const out = renderDailyTemplate(
      "# {{title}}\n{{date}} / {{date:dddd, MMMM D YYYY}} / {{yesterday}} → {{tomorrow:MM-DD}}",
      { date, now: new Date("2026-08-28T15:04:05Z"), timeZone: "America/Denver" },
    );
    expect(out).toBe("# 2026-08-28\n2026-08-28 / Friday, August 28 2026 / 2026-08-27 → 08-29");
  });
  it("renders time in the vault timezone", () => {
    const out = renderDailyTemplate("{{time}} {{time:H[h]}}", {
      date,
      now: new Date("2026-08-28T15:04:05Z"), // 09:04 in Denver (MDT)
      timeZone: "America/Denver",
    });
    expect(out).toBe("09:04 9h");
  });
  it("leaves unknown braces alone", () => {
    expect(renderDailyTemplate("{{nope}} {{date}}", { date })).toBe("{{nope}} 2026-08-28");
  });
});

describe("shiftDay", () => {
  it("crosses month and year boundaries", () => {
    expect(shiftDay("2026-01-01", -1)).toBe("2025-12-31");
    expect(shiftDay("2026-02-28", 1)).toBe("2026-03-01");
    expect(shiftDay("2028-02-28", 1)).toBe("2028-02-29");
  });
});

describe("isDailyNoteRel", () => {
  it("matches only root-level ISO dates", () => {
    expect(isDailyNoteRel("2026-08-28.md")).toBe(true);
    expect(isDailyNoteRel("specs/2026-08-28.md")).toBe(false);
    expect(isDailyNoteRel("2026-08-28 copy.md")).toBe(false);
    expect(isDailyNoteRel("shopping list.md")).toBe(false);
  });
});

describe("ensureDailyNote", () => {
  let vault: string;
  beforeEach(async () => {
    vault = await mkdtemp(join(tmpdir(), "daily-note-"));
    await mkdir(join(vault, "_templates"));
    await writeFile(join(vault, DAILY_TEMPLATE_REL), "## plan\n\n<!-- {{date}} -->\n", "utf8");
  });
  afterEach(() => rm(vault, { recursive: true, force: true }));

  it("creates today's note from the template once, then leaves it alone", async () => {
    const a = await ensureDailyNote({ vaultDir: vault, date: "2026-08-28" });
    expect(a.created).toBe(true);
    expect(a.rel).toBe("2026-08-28.md");
    expect(await readFile(a.path, "utf8")).toBe("## plan\n\n<!-- 2026-08-28 -->\n");
    // registered as a machine write so the watcher won't treat it as a hand edit
    expect(isSelfWrite("2026-08-28.md", contentSha(a.content))).toBe(true);

    await writeFile(join(vault, DAILY_TEMPLATE_REL), "CHANGED\n", "utf8");
    await writeFile(a.path, "## plan\n- typed by hand\n", "utf8");
    const b = await ensureDailyNote({ vaultDir: vault, date: "2026-08-28" });
    expect(b.created).toBe(false);
    expect(b.content).toBe("## plan\n- typed by hand\n");
  });

  it("still creates (empty) when the template is missing", async () => {
    await rm(join(vault, DAILY_TEMPLATE_REL));
    const r = await ensureDailyNote({ vaultDir: vault, date: "2026-08-29" });
    expect(r.created).toBe(true);
    expect(r.content).toBe("");
  });

  it("is race-safe: concurrent ensures produce one file, one creator", async () => {
    const rs = await Promise.all(
      Array.from({ length: 5 }, () => ensureDailyNote({ vaultDir: vault, date: "2026-08-30" })),
    );
    expect(rs.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(rs.map((r) => r.content)).size).toBe(1);
  });

  it("defaults to today in the vault timezone", async () => {
    // 2026-08-29T05:30Z is still 2026-08-28 23:30 in Denver
    const r = await ensureDailyNote({ vaultDir: vault, now: new Date("2026-08-29T05:30:00Z") });
    expect(r.rel).toBe("2026-08-28.md");
  });
});
