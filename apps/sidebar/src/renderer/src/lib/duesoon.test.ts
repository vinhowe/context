import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { type Model, type Draft } from "$shared/model";
import { dueSoon } from "./duesoon";
import { localModel } from "$shared/livestore/local";

const AT = "2026-10-13T18:00:00.000Z";
const TODAY = "2026-10-13"; // a Tuesday

function log(...drafts: Draft[]): Model {
  const m = localModel();
  for (const d of drafts) m.apply({ id: newId(), at: AT, actor: "you", device: "t", ...d });
  return m;
}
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
