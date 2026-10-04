import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ThreadsLens,
  findRegion,
  stripThreadsRegion,
  writeRegion,
  parseSections,
  deriveThreads,
  parseWait,
  changedOutsideRegion,
} from "./threads.js";
import { fuzzyScore } from "@note-agent/shared";

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );
/** The value, or a failed test when it's missing. */
function must<T>(v: T | null | undefined): T {
  if (v == null) throw new Error("expected a value");
  return v;
}

describe("region parse/render", () => {
  const note =
    "## plan\n\n- captured thing\n\n------\n# threads\n## eval sweep\n- 14:02 from: paper eval\n- 14:40 wait: sweep · 15:00\n------\n";
  it("finds the region only at the end and preserves everything above byte-for-byte", () => {
    const r = must(findRegion(note));
    expect(r.body).toBe("## eval sweep\n- 14:02 from: paper eval\n- 14:40 wait: sweep · 15:00");
    expect(stripThreadsRegion(note)).toBe("## plan\n\n- captured thing\n");
    const sections = parseSections(r.body, "2026-09-12");
    const out = writeRegion(note, sections);
    expect(out).toBe(note);
  });
  it("ignores a hand-written rule that is not the region", () => {
    expect(findRegion("a\n------\nb\n")).toBeNull();
    expect(findRegion("a\n---\n# threads\n## x\n---\n")).toBeNull(); // three dashes = user
  });
  it("appends a region to a note without one", () => {
    const out = writeRegion("## plan\n\n", [{ day: "d", name: "x", lines: [{ time: "09:00", text: "started" }] }]);
    expect(out).toBe("## plan\n\n------\n# threads\n## x\n- 09:00 started\n------\n");
  });
});

describe("deriveThreads", () => {
  it("derives status from the last line and groups sections across days until done", () => {
    const secs = [
      ...parseSections("## a\n- 09:00 started\n- 09:30 wait: job · 10:00", "2026-09-10"),
      ...parseSections("## a\n- 08:00 continued\n- 08:10 plot it\n- 09:00 done\n## a\n- 10:00 started", "2026-09-11"),
    ];
    const ts = deriveThreads(secs);
    expect(ts).toHaveLength(2);
    expect(must(ts[0]).status).toBe("done");
    expect(must(ts[0]).days).toEqual(["2026-09-10", "2026-09-11"]);
    expect(must(ts[0]).cue).toBe("plot it");
    expect(must(ts[1]).status).toBe("active");
    expect(must(ts[1]).startedDay).toBe("2026-09-11");
  });
});

describe("parseWait / fuzzy", () => {
  it("splits what / duration / cue", () => {
    expect(parseWait("sweep 20m then plot loss")).toEqual({ what: "sweep", minutes: 20, cue: "then plot loss" });
    expect(parseWait("the build 1h")).toEqual({ what: "the build", minutes: 60, cue: "" });
    expect(parseWait("reviewer")).toEqual({ what: "reviewer", minutes: null, cue: "" });
  });
  it("ranks prefix over word-prefix over substring over subsequence", () => {
    expect(fuzzyScore("pa", "paper eval")).toBeGreaterThan(fuzzyScore("ev", "paper eval"));
    expect(fuzzyScore("ev", "paper eval")).toBeGreaterThan(fuzzyScore("per", "paper eval"));
    expect(fuzzyScore("pv", "paper eval")).toBeGreaterThan(0);
    expect(fuzzyScore("zz", "paper eval")).toBe(0);
  });
});

describe("ThreadsLens ops", () => {
  let vault: string;
  let clock: Date;
  let lens: ThreadsLens;
  const tz = "America/Denver";
  beforeEach(async () => {
    vault = await mkdtemp(join(tmpdir(), "threads-"));
    await mkdir(join(vault, "_templates"));
    await writeFile(join(vault, "_templates", "daily.md"), "## plan\n\n", "utf8");
    clock = new Date("2026-09-12T20:00:00Z"); // 14:00 Denver
    lens = new ThreadsLens({ vaultDir: vault, timeZone: tz, now: () => clock });
  });
  afterEach(() => rm(vault, { recursive: true, force: true }));
  const tick = (min: number) => (clock = new Date(clock.getTime() + min * 60_000));
  const today = () => readFile(join(vault, "2026-09-12.md"), "utf8");

  it("new / cue / wait / done round-trip through the daily note", async () => {
    let s = await lens.op("new", "paper eval");
    expect(s.current).toBe("paper eval");
    tick(2);
    s = await lens.op("new", "eval sweep");
    expect(s.current).toBe("eval sweep");
    expect(must(s.threads.find((t) => t.name === "eval sweep")).parent).toBe("paper eval");
    tick(38);
    s = await lens.op("wait", "sweep 20m then plot loss");
    const t = must(s.threads.find((x) => x.name === "eval sweep"));
    expect(t.status).toBe("waiting");
    expect(t.wait).toEqual({ what: "sweep", untilLocal: "15:00", until: "2026-09-12T21:00:00.000Z" });
    expect(t.cue).toBe("then plot loss"); // cue line precedes the wait mark
    expect(await exists(join(vault, "specs", "waits", "eval-sweep.md"))).toBe(true);
    expect(await today()).toBe(
      [
        "## plan",
        "",
        "------",
        "# threads",
        "## paper eval",
        "- 14:00 started",
        "## eval sweep",
        "- 14:02 from: paper eval",
        "- 14:40 then plot loss",
        "- 14:40 wait: sweep · 15:00",
        "------",
        "",
      ].join("\n"),
    );
    tick(30);
    s = await lens.op("cue", "plotted; loss flat");
    expect(must(s.threads.find((x) => x.name === "eval sweep")).status).toBe("active");
    expect(await exists(join(vault, "specs", "waits", "eval-sweep.md"))).toBe(false); // wait over → spec gone
    tick(1);
    s = await lens.op("done");
    expect(s.current).toBe("paper eval"); // popped to parent
    expect(s.threads.map((x) => x.name)).toEqual(["paper eval"]); // done thread hidden
    const text = await today();
    expect(text).toContain("- 15:11 done\n------");
    expect(text).toContain("## paper eval\n- 14:00 started\n- 15:11 resumed\n");
  });

  it("same-minute ops: the thread the op landed on is current (stamps tie)", async () => {
    await lens.op("new", "a");
    let s = await lens.op("new", "b"); // same minute as a
    expect(s.current).toBe("b");
    s = await lens.op("go", "a"); // resumed on a, still the same minute
    expect(s.current).toBe("a");
    s = await lens.op("cue", "note on a");
    expect(s.current).toBe("a");
    s = await lens.op("done"); // pops to b? a was spawned from... a is root; b from a
    expect(s.current).toBe("b"); // b is the only live thread left
  });

  it("a no-op go to the current thread keeps its wait spec; a cue ends the wait", async () => {
    await lens.op("new", "a");
    tick(1);
    await lens.op("wait", "job 15m");
    const spec = join(vault, "specs", "waits", "a.md");
    expect(await exists(spec)).toBe(true);
    tick(1);
    let s = await lens.op("go", "a");
    expect(must(s.threads[0]).status).toBe("waiting");
    expect(await exists(spec)).toBe(true);
    tick(1);
    s = await lens.op("cue", "back");
    expect(must(s.threads[0]).status).toBe("active");
    expect(await exists(spec)).toBe(false);
  });

  it("cue with no current thread is an error; the note is untouched", async () => {
    await expect(lens.op("cue", "x")).rejects.toThrow(/no current thread/);
    expect(await exists(join(vault, "2026-09-12.md"))).toBe(true); // ensured, but
    expect(findRegion(await today())).toBeNull(); // no region created
  });

  it("go: fuzzy switch, `..` = parent, resumed line stamped", async () => {
    await lens.op("new", "paper eval");
    tick(1);
    await lens.op("new", "eval sweep");
    tick(1);
    let s = await lens.op("go", "pa");
    expect(s.current).toBe("paper eval");
    expect(await today()).toContain("- 14:02 resumed");
    tick(1);
    s = await lens.op("go", "ev");
    expect(s.current).toBe("eval sweep");
    tick(1);
    s = await lens.op("go", "..");
    expect(s.current).toBe("paper eval");
  });

  it("names are unique among live threads only; a done name can be reused", async () => {
    await lens.op("new", "email");
    tick(1);
    const s = await lens.op("new", "email");
    expect(s.current).toBe("email (2)");
    tick(1);
    await lens.op("done"); // email (2) done → pops to nothing (no parent... spawned from email)
    tick(1);
    await lens.op("go", "email");
    tick(1);
    await lens.op("done");
    tick(1);
    const s2 = await lens.op("new", "email");
    expect(s2.current).toBe("email");
    expect(s2.threads).toHaveLength(1);
  });

  it("continues across days and promotes to an embed index", async () => {
    await lens.op("new", "long thing");
    clock = new Date("2026-09-13T16:00:00Z"); // next day, 10:00
    const s = await lens.op("cue", "back at it");
    const t = must(s.threads[0]);
    expect(t.days).toEqual(["2026-09-12", "2026-09-13"]);
    const day2 = await readFile(join(vault, "2026-09-13.md"), "utf8");
    expect(day2).toContain("## long thing\n- 10:00 continued\n- 10:00 back at it");
    const idx = await readFile(join(vault, "threads", "long-thing.md"), "utf8");
    expect(idx).toBe("started 2026-09-12\n\n------\n![[2026-09-12#long thing]]\n![[2026-09-13#long thing]]\n------\n");
    // Human prose above the region survives re-promotion
    await writeFile(
      join(vault, "threads", "long-thing.md"),
      "my notes\n\n------\n![[2026-09-12#long thing]]\n------\n",
    );
    clock = new Date("2026-09-14T16:00:00Z");
    await lens.op("cue", "day three");
    expect(await readFile(join(vault, "threads", "long-thing.md"), "utf8")).toBe(
      "my notes\n\n------\n![[2026-09-12#long thing]]\n![[2026-09-13#long thing]]\n![[2026-09-14#long thing]]\n------\n",
    );
  });

  it("park pops to parent and the region never touches captures above it", async () => {
    await writeFile(join(vault, "2026-09-12.md"), "## plan\n\n## observations\n- a thought (2026-09-12)\n", "utf8");
    await lens.op("new", "a");
    tick(1);
    await lens.op("new", "b");
    tick(1);
    const s = await lens.op("park");
    expect(s.current).toBe("a");
    expect(must(s.threads.find((t) => t.name === "b")).status).toBe("parked");
    const text = await today();
    expect(stripThreadsRegion(text)).toBe("## plan\n\n## observations\n- a thought (2026-09-12)\n");
    expect(changedOutsideRegion("## plan\n\n## observations\n- a thought (2026-09-12)\n", text)).toBe(false);
  });
});
