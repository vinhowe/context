// What yesterday left open (yesterday.ts), held to the recorded cases the phone reads too: the
// same facts, read on either device, offer the same lines on each day, in the same order.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fromYesterday, offeredWithout } from "./yesterday";
import type { Draft, Ev } from "./model";
import { Timeline } from "./timeline";

interface Case {
  name: string;
  day: string;
  facts: Ev[];
  offered: { entry: string; from: string }[];
}

const cases = JSON.parse(readFileSync(new URL("./yesterday.cases.json", import.meta.url), "utf8")) as Case[];

describe("what yesterday left open, offered", () => {
  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const t = new Timeline();
    t.add(c.facts);
    const got = fromYesterday(t.model, c.day).map(({ entry, day }) => ({ entry, from: day }));
    expect(got).toEqual(c.offered);
  });
});

describe("what would be offered", () => {
  const facts = (...more: Ev[]): Ev[] => [
    ...(cases.find((c) => c.name.startsWith("a line not done is offered"))?.facts ?? []),
    ...more,
  ];
  const envelope = (d: Draft, at: string): Ev => ({
    id: `01M6${at.replace(/\D/g, "").slice(0, 22)}`,
    v: 1,
    at,
    actor: "you",
    device: "test",
    ...d,
  });

  it("is yesterday's line, were nothing chosen for it today; not one from before that", () => {
    const t = new Timeline();
    t.add(facts(envelope({ type: "commit", data: { entry: "a", day: "2026-11-03" } }, "2026-11-03T15:00:00.000Z")));
    expect(offeredWithout(t.model, "a", "2026-11-03")).toBe(true);
    expect(offeredWithout(t.model, "a", "2026-11-05")).toBe(false);
    t.add([
      envelope({ type: "mark", data: { entry: "a", day: "2026-11-02", outcome: "done" } }, "2026-11-03T16:00:00.000Z"),
    ]);
    expect(offeredWithout(t.model, "a", "2026-11-03")).toBe(false);
  });
});
