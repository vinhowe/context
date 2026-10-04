import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEATURES } from "$shared/features";
import { commandWord, type Count } from "$shared/usage";
import { parseFilter, shapeOf } from "../renderer/src/lib/filter";
import { configureUsage, flushUsage, used } from "../renderer/src/lib/usage";
import { catalogOf, UsageLog, usedMain } from "./usage";

const NOW = Date.parse("2026-10-05T14:03:20Z");
let dir = "";

const lines = (month: string): unknown[] =>
  readFileSync(join(dir, `${month}.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l): unknown => JSON.parse(l));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  dir = join(mkdtempSync(join(tmpdir(), "usage-")), "usage");
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(join(dir, ".."), { recursive: true, force: true });
});

describe("the usage log", () => {
  it("says when a build started, and what it has once a month", () => {
    const log = new UsageLog(dir, "photon");
    log.start(NOW);
    log.start(NOW + 1000);
    const catalog = catalogOf(FEATURES);
    expect(lines("2026-10")).toEqual([
      { catalog, features: [...FEATURES] },
      { m: "2026-10-05T14:03", d: "photon", start: catalog },
      { m: "2026-10-05T14:03", d: "photon", start: catalog },
    ]);
  });

  it("keeps twelve months", () => {
    mkdirSync(dir, { recursive: true });
    for (const month of ["2025-09", "2025-10", "2025-11", "notes"]) writeFileSync(join(dir, `${month}.jsonl`), "");
    new UsageLog(dir, "photon").start(NOW);
    expect(readdirSync(dir).sort()).toEqual(["2025-11.jsonl", "2026-10.jsonl", "notes.jsonl"]);
  });

  it("writes what main counted and what the window sent, by device, and drops the rest", () => {
    const log = new UsageLog(dir, "photon");
    usedMain("summon", "⌥Space");
    log.take([{ m: "2026-10-05T14:02", f: "move.line", via: "j", in: "thread", n: 7 }, { f: "nothing" }]);
    log.take("junk");
    log.flush();
    expect(lines("2026-10")).toEqual([
      { m: "2026-10-05T14:02", f: "move.line", via: "j", in: "thread", n: 7, d: "photon" },
      { m: "2026-10-05T14:03", f: "summon", via: "⌥Space", n: 1, d: "photon" },
    ]);
  });

  it("never fails the app: a folder it can't write to drops the counts", () => {
    writeFileSync(dir, "not a folder");
    const log = new UsageLog(dir, "photon");
    expect(() => {
      log.start(NOW);
      usedMain("summon");
      log.flush();
    }).not.toThrow();
    expect(existsSync(join(dir, "2026-10.jsonl"))).toBe(false);
  });
});

describe("no text reaches a record", () => {
  it("from what was typed, through the window, to the file", () => {
    const secret = ["waiting", "Sam", "framing", "groceries", "hello", "01JABCDEFGHJKMNPQRSTVWXYZ0"];
    const log = new UsageLog(dir, "photon");
    configureUsage({ where: () => ({ in: "thread", row: "entry" }), send: (c: Count[]) => log.take(c) });
    // A :defer line with a reason, an unknown command with words, a filter with words, a #
    // picked thread, and a count that someone tried to put text into.
    used("plan.defer", "fri waiting on Sam");
    used("command.unknown", commandWord("hello there"));
    const f = parseFilter("#>=4 framing");
    if ("error" in f) throw new Error(f.error);
    used("filter.set", shapeOf(f));
    used("mention.thread", "groceries list");
    flushUsage();
    log.take([{ m: "2026-10-05T14:03", f: "yank", n: 1, text: "Sam", entry: secret[5], via: "framing it" }]);
    log.flush();
    const written = readFileSync(join(dir, "2026-10.jsonl"), "utf8");
    for (const s of secret) expect(written).not.toContain(s);
    expect(lines("2026-10")).toEqual([
      { m: "2026-10-05T14:03", f: "plan.defer", in: "thread", row: "entry", n: 1, d: "photon" },
      { m: "2026-10-05T14:03", f: "command.unknown", in: "thread", row: "entry", n: 1, d: "photon" },
      { m: "2026-10-05T14:03", f: "filter.set", via: "both", in: "thread", row: "entry", n: 1, d: "photon" },
      { m: "2026-10-05T14:03", f: "mention.thread", in: "thread", row: "entry", n: 1, d: "photon" },
      { m: "2026-10-05T14:03", f: "yank", n: 1, d: "photon" },
    ]);
  });
});
