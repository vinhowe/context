import { describe, expect, it } from "vitest";
import { Looker, type Said } from "./looking";

const S = 1000;
function looker(): { l: Looker; said: Said[] } {
  const said: Said[] = [];
  let n = 0;
  return {
    l: new Looker(
      "X",
      (s) => said.push(s),
      () => `L${String(n++)}`,
    ),
    said,
  };
}
const span = (s: Said) => [s.id, s.from / S, s.to / S, s.over];

describe("a page's looks", () => {
  it("starts with something happening, says it again each minute, and ends 30s after the last", () => {
    const { l, said } = looker();
    for (let t = 0; t <= 90; t += 5) {
      l.active(t * S);
      l.tick(t * S);
    }
    l.tick(125 * S);
    expect(said.map(span)).toEqual([
      ["L0", 0, 0, false],
      ["L0", 0, 60, false],
      ["L0", 0, 90, true],
    ]);
  });

  it("out of sight, it's over at the last thing that happened; back within 30s, the same look goes on", () => {
    const { l, said } = looker();
    l.active(0);
    l.active(10 * S);
    l.away(12 * S);
    l.active(30 * S);
    l.away(31 * S);
    l.active(100 * S);
    expect(said.map(span)).toEqual([
      ["L0", 0, 0, false],
      ["L0", 0, 10, true],
      ["L0", 0, 30, false],
      ["L0", 0, 30, true],
      ["L1", 100, 100, false],
    ]);
  });

  it("counts on live while something's happening, held at the last thing once quiet", () => {
    const { l } = looker();
    l.active(0);
    l.active(10 * S);
    expect(l.current(12 * S)).toEqual({ id: "L0", ms: 12 * S });
    expect(l.current(20 * S)).toEqual({ id: "L0", ms: 10 * S });
    l.away(21 * S);
    expect(l.current(21 * S)).toBeNull();
  });
});
