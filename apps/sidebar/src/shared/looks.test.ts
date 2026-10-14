import { describe, expect, it } from "vitest";
import { Model } from "./model";

const at = (min: number) => new Date(Date.UTC(2026, 9, 13, 20, min)).toISOString();
let n = 0;
/** A look said, its times in minutes past 20:00. */
function look(m: Model, id: string, [from, to]: [number, number], app = "X"): void {
  const data = { id, app, from: at(from), to: at(to) };
  m.apply({ id: `E${String(n++)}`, v: 1, at: at(to), actor: "context", device: "chrome", type: "look", data });
}

describe("looks", () => {
  it("the latest said for a look stands", () => {
    const m = new Model();
    look(m, "a", [0, 1]);
    look(m, "a", [0, 3]);
    look(m, "b", [10, 10], "YouTube");
    expect(m.looks.all(Date.UTC(2026, 9, 13, 21)).map((l) => [l.app, l.to - l.from, l.going])).toEqual([
      ["X", 3 * 60_000, false],
      ["YouTube", 0, false],
    ]);
  });

  it("one said within two minutes is still going, to now; not said again, it ended at its last word", () => {
    const m = new Model();
    look(m, "a", [0, 5]);
    expect(m.looks.all(Date.UTC(2026, 9, 13, 20, 6))[0]).toMatchObject({
      going: true,
      to: Date.UTC(2026, 9, 13, 20, 6),
    });
    expect(m.looks.all(Date.UTC(2026, 9, 13, 20, 8))[0]).toMatchObject({
      going: false,
      to: Date.UTC(2026, 9, 13, 20, 5),
    });
  });

  it("is in no thread and no list", () => {
    const m = new Model();
    look(m, "a", [0, 1]);
    expect(m.threads()).toEqual([]);
    expect(m.unfiled()).toEqual([]);
  });

  it("said to be over, it's over at once", () => {
    const m = new Model();
    const data = { id: "a", app: "X", from: at(0), to: at(5), over: true };
    m.apply({ id: "E-over", v: 1, at: at(5), actor: "context", device: "chrome", type: "look", data });
    expect(m.looks.all(Date.UTC(2026, 9, 13, 20, 5, 30))[0]).toMatchObject({ going: false, over: true });
  });
});
