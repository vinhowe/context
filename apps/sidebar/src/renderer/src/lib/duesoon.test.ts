import { describe, expect, it } from "vitest";
import { createClock } from "$tests/test-helpers";
import { dueSoon } from "./duesoon";

const TODAY = "2026-10-13"; // a Tuesday
const { makeModel: log } = createClock("2026-10-13T18:00:00.000Z", 0, "t");
const ids = (rows: { entry: { id: string }; due: string }[]) => rows.map((r) => [r.entry.id, r.due]);

describe("what's due before it asks", () => {
  it("due soon until its start day comes; planned, not (but a plan gone by is no plan)", () => {
    const m = log(
      { type: "create", data: { entry: "a", text: "a" } },
      { type: "due", data: { entry: "a", day: "2026-10-20" } },
      { type: "create", data: { entry: "b", text: "b" } },
      { type: "due", data: { entry: "b", day: "2026-10-22" } },
      { type: "commit", data: { entry: "b", day: TODAY } },
    );
    expect(ids(dueSoon(m, TODAY))).toEqual([["a", "2026-10-20"]]);
    expect(ids(dueSoon(m, "2026-10-17"))).toEqual([["b", "2026-10-22"]]);
  });
});
