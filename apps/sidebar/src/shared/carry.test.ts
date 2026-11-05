// Carrying a day line over (carry.ts), held to the recorded cases the phone reads too: the same
// facts, read on either device, carry the same lines to each day, from the same day, in the same
// order.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { carriedBefore, carriedOn } from "./carry";
import type { Draft, Ev } from "./model";
import { Timeline } from "./timeline";

interface Case {
  name: string;
  day: string;
  facts: Ev[];
  carried: { entry: string; from: string; age: number }[];
}

const cases = JSON.parse(readFileSync(new URL("./carry.cases.json", import.meta.url), "utf8")) as Case[];

describe("a day line carried over", () => {
  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const t = new Timeline();
    t.add(c.facts);
    const got = carriedOn(t.model, c.day).map(({ entry, day, age }) => ({ entry, from: day, age }));
    expect(got).toEqual(c.carried);
  });
});

describe("what would be carried", () => {
  const facts = (...more: Ev[]): Ev[] => [
    ...(cases.find((c) => c.name.startsWith("a line not done is carried"))?.facts ?? []),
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

  it("is the line committed earlier, were nothing chosen for it that day", () => {
    const t = new Timeline();
    t.add(facts(envelope({ type: "commit", data: { entry: "a", day: "2026-11-03" } }, "2026-11-03T15:00:00.000Z")));
    expect(carriedBefore(t.model, "a", "2026-11-03")).toBe(true);
    expect(carriedBefore(t.model, "a", "2026-11-10")).toBe(false);
    t.add([
      envelope({ type: "mark", data: { entry: "a", day: "2026-11-02", outcome: "done" } }, "2026-11-03T16:00:00.000Z"),
    ]);
    expect(carriedBefore(t.model, "a", "2026-11-03")).toBe(false);
  });
});
