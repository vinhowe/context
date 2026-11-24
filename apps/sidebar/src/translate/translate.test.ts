import { describe, expect, it } from "vitest";
import { translate } from "./translate";

let n = 0;
const old = (type: string, data: object, at = `2026-10-01T10:00:${String(++n).padStart(2, "0")}Z`) => ({
  id: `F${String(n)}`,
  type,
  v: 1,
  at,
  actor: "you",
  device: "mac",
  data,
});

describe("translate", () => {
  it("keeps what's in vocabulary 2, without v, in the old order", () => {
    const later = old("edit", { entry: "a", text: "two" }, "2026-10-02T00:00:00Z");
    const t = translate([later, old("create", { entry: "a", text: "one" })]);
    expect(t.log.map((f) => f.type)).toEqual(["create", "edit"]);
    expect(t.log[0]).not.toHaveProperty("v");
  });

  it("drops the dead, habits and focus; moves looks out", () => {
    const t = translate([
      old("canvas", { item: "x" }),
      old("habit", { entry: "a", from: "2026-10-01", per: "day" }),
      old("focus", { thread: "a" }),
      old("look", { id: "l", app: "X", from: "a", to: "b" }),
      old("levitate", {}),
      null,
    ]);
    expect(t.log).toEqual([]);
    expect(t.looks.map((f) => f.type)).toEqual(["look"]);
    expect(t.report["(unreadable)"]).toEqual({ dropped: 1 });
    expect(t.report.levitate).toEqual({ "dropped: doesn't check": 1 });
  });

  it("reshapes old forms: restance and a stance with a new filing as feel, open on: false as open", () => {
    const t = translate([
      old("create", { entry: "a", text: "a" }),
      old("create", { entry: "t", text: "t" }),
      old("file", { entry: "a", thread: "t", stance: 4 }),
      old("file", { entry: "a", thread: "t", stance: 2 }), // filed already: its stance never counted
      old("restance", { entry: "a", thread: "t", stance: 5 }),
      old("open", { entry: "t", on: false }),
    ]);
    expect(t.log.map((f) => [f.type, f.data])).toEqual([
      ["create", { entry: "a", text: "a" }],
      ["create", { entry: "t", text: "t" }],
      ["file", { entry: "a", thread: "t" }],
      ["feel", { entry: "a", stance: 4 }],
      ["file", { entry: "a", thread: "t" }],
      ["feel", { entry: "a", stance: 5 }],
      ["open", { entry: "t" }],
    ]);
  });

  it("drops a commit that was an old break, or a habit taken on", () => {
    const t = translate([
      old("commit", { entry: "a", day: "2026-10-01", app: "X" }),
      old("commit", { entry: "b", day: "2026-10-01", habit: true }),
      old("commit", { entry: "c", day: "2026-10-01" }),
    ]);
    expect(t.log.map((f) => (f.data as { entry: string }).entry)).toEqual(["c"]);
  });
});
