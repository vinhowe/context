import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FEATURES } from "../shared/features";
import type { Situation } from "./chances";
import { date, printUsage } from "./print";
import { report } from "./report";
import { parseUsage, readFolder } from "./source";
import { summarize } from "./summary";

const day = (n: number): string => `2026-09-${String(n).padStart(2, "0")}`;
const at = (n: number): string => `${day(n)}T18:00`; // midday on neutron: the same day in any zone near
const json = (o: object): string => JSON.stringify(o);

/** Twenty days of use: a build without the pins view from the 1st, one with it from the 17th. */
function file(): string {
  const out = [
    json({ catalog: "a", features: FEATURES.filter((f) => f !== "pins.view") }),
    json({ m: at(1), d: "photon", start: "a" }),
    json({ catalog: "b", features: [...FEATURES] }),
    json({ m: at(17), d: "photon", start: "b" }),
  ];
  for (let n = 1; n <= 20; n++)
    out.push(json({ m: at(n), d: "photon", f: "move.line", via: "j", in: "thread", n: 30 }));
  out.push(json({ m: at(3), d: "photon", f: "file.move", via: "m", in: "thread", row: "entry", n: 1 }));
  out.push(json({ m: at(3), d: "photon", f: "row.remove", via: "dd", in: "today", row: "yesterday", n: 1 }));
  out.push(json({ m: at(4), d: "photon", f: "focus.tracking", via: "click", in: "thread", n: 2 }));
  out.push(json({ m: at(5), d: "photon", f: "undo", via: "u", in: "thread", n: 9, by: "cdp" }));
  out.push(json({ m: at(6), d: "photon", f: "old.thing", n: 4 }));
  // Lines carrying text, as if something had tried: the text is never read.
  out.push(json({ m: at(6), d: "photon", f: "yank", n: 1, text: "my secret words", via: "secret words" }));
  out.push(json({ note: "my secret words" }), "not json, secret");
  return out.join("\n");
}

const CHANCES = new Map<string, Set<Situation>>([
  [day(3), new Set<Situation>(["yesterday"])],
  [day(4), new Set<Situation>(["plan", "yesterday"])],
]);

describe("reading usage files", () => {
  it("sorts counts, starts, catalogs and gone features, and skips the rest", () => {
    const u = parseUsage(file());
    expect(u.lines).toHaveLength(25);
    expect(u.starts.map((s) => s.start)).toEqual(["a", "b"]);
    expect([...u.catalogs.keys()]).toEqual(["a", "b"]);
    expect(u.gone).toEqual([{ f: "old.thing", m: at(6), n: 4, d: "photon" }]);
    expect(u.skipped).toBe(2);
    expect(JSON.stringify(u.lines)).not.toContain("secret");
  });

  it("says when a folder isn't there", () => {
    expect(readFolder("/nowhere/at/all")).toEqual({ missing: "/nowhere/at/all" });
  });
});

describe("the reckoning", () => {
  const s = summarize(parseUsage(file()), CHANCES);
  const use = (f: string) => s.features.find((x) => x.f === f);

  it("counts days in use, leaving out what an agent did", () => {
    expect(s.days).toHaveLength(20);
    expect(s.driven).toEqual({ uses: 9, days: 1 });
    expect(use("undo")?.uses).toBe(0);
    expect(summarize(parseUsage(file()), CHANCES, true).features.find((x) => x.f === "undo")?.uses).toBe(9);
  });

  it("measures each feature from when it first ran here", () => {
    expect(use("thread.open")).toMatchObject({ uses: 0, since: day(1), days: 20 });
    expect(use("pins.view")).toMatchObject({ uses: 0, since: day(17), days: 4 });
    expect(use("move.line")).toMatchObject({ uses: 600, last: day(20) });
    expect(use("focus.tracking")).toMatchObject({ uses: 2, mouse: 2 });
  });

  it("knows when there was a chance", () => {
    const carried = s.situations.find((x) => x.label === "dd on a row from yesterday");
    expect(carried).toEqual({ label: "dd on a row from yesterday", uses: 1, usedDays: 1, chanceDays: 2 });
    expect(s.situations.find((x) => x.label === "dd on the plan")).toMatchObject({ uses: 0, chanceDays: 1 });
  });

  it("keeps what the table has dropped", () => {
    expect(s.gone).toEqual([{ f: "old.thing", uses: 4, last: day(6) }]);
  });
});

describe("the report", () => {
  const text = printUsage(summarize(parseUsage(file()), CHANCES), "photon").join("\n");

  it("leads with what's never used, since it existed, and holds back on what's new", () => {
    expect(text).toContain(`Sidebar usage on photon: ${date(day(1))} to ${date(day(20))}, 20 days in use`);
    expect(text).toMatch(/Never used, since they existed \(\d+\)/);
    expect(text).toMatch(/thread\.open +20 days +:open: a finished thread open again/);
    expect(text).toMatch(/Too new to say \(under 7 days in use\): pins\.view/);
  });

  it("says what's rare, what's most used, by area, and what was left out", () => {
    expect(text).toMatch(/Rarely used[^\n]*\n {2}Filing\n {4}file\.move +1 in 20 days, last Sep 3 +m/);
    expect(text).toMatch(/Most used\n {4}move\.line +600, last Sep 20/);
    expect(text).toMatch(/ {2}Moving +8 +1 +7 +600 +0%/);
    expect(text).toContain("Left out: what an agent did over CDP on 1 day (9 uses); --all keeps it.");
    expect(text).toMatch(/dd on a row from yesterday +had the chance on 2 of 20 days, used on 1 day/);
    expect(text).toMatch(/Not in the table any more\n {4}old\.thing +4, last Sep 6/);
  });

  it("never prints text from the files", () => {
    expect(text).not.toContain("secret");
    expect(text).not.toContain("·");
  });
});

describe("pnpm usage", () => {
  it("says plainly that there's nothing yet, and still shows the event log", () => {
    const dir = mkdtempSync(join(tmpdir(), "report-"));
    try {
      const events = join(dir, "events.jsonl");
      writeFileSync(events, "");
      const out = report(["--from", join(dir, "usage"), "--events", events]).join("\n");
      expect(out).toContain(`No usage counted on this machine yet: ${join(dir, "usage")} isn't there.`);
      expect(out).toContain("From the hub's event log (every device): nothing yet, 0 events");
      expect(report(["--from", dir, "--events", join(dir, "none")]).join("\n")).toContain("No event log at");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
