import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { mkDiskTempDir } from "../../../../scripts/disk-tmp.ts";
import type { Snapshot } from "./drive.ts";
import { compare, record } from "./report.ts";

const start: Snapshot = {
  i: 0,
  label: "start",
  scroll: "0",
  text: "start",
  focus: "body",
  selected: [],
  calls: [],
  dom: "old",
};

it("puts a later text or focus change ahead of earlier DOM and screenshot noise", () => {
  const next = { ...start, i: 1, label: "find", input: "search" };
  const diffs = compare(
    [{ ...start, shot: "a" }, next],
    [
      { ...start, dom: "new", shot: "b" },
      { ...start, i: 1, text: "changed", focus: "input" },
    ],
  );
  expect(diffs.map((d) => d.field)).toEqual(["text", "focus", "input", "dom", "shot"]);
  expect(diffs[0]?.message).toContain("#1 find [text]");
});

it("leaves the previous recording intact on page errors and still records a clean trace", (t) => {
  const { dir, cleanup } = mkDiskTempDir("behavior-record-");
  t.onTestFinished(cleanup);
  const path = join(dir, "golden.json");
  writeFileSync(path, "previous");
  const trace = { steps: [start], used: [], errors: ["page failed"] };
  expect(record(path, trace)).toBe(1);
  expect(readFileSync(path, "utf8")).toBe("previous");
  expect(record(path, { ...trace, errors: [] })).toBe(0);
  expect(readFileSync(path, "utf8")).toBe(JSON.stringify(trace.steps, null, 1) + "\n");
});
