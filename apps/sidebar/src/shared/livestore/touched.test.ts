// The entries' stamps (touched.ts): a fact that changes an entry stamps it above every stamp before,
// so reading what's stamped since the last look gives just the entries changed since, once each.
import { describe, expect, it } from "vitest";
import type { Draft, Ev } from "../model";
import { LocalProjection } from "./local";

let n = 0;
const fact = (d: Draft): Ev => ({
  id: `F${String(++n)}`,
  at: "2026-11-24T12:00:00.000Z",
  actor: "you",
  device: "t",
  ...d,
});

function since(p: LocalProjection, last: number): { ids: string[]; last: number } {
  const rows = p.rows("select n, id from touched where n > $n order by n", { n: last }) as { n: number; id: string }[];
  return { ids: rows.map((r) => r.id), last: Math.max(last, ...rows.map((r) => r.n)) };
}

describe("the entries' stamps", () => {
  it("gives the entries changed since the last look, each once, the latest last", () => {
    const p = new LocalProjection();
    p.put(fact({ type: "create", data: { entry: "a", text: "a" } }));
    p.put(fact({ type: "create", data: { entry: "t", text: "thread" } }));
    const first = since(p, 0);
    expect(first.ids).toEqual(["a", "t"]);
    p.put(fact({ type: "edit", data: { entry: "a", text: "a again" } }));
    p.put(fact({ type: "file", data: { entry: "b", thread: "t" } })); // (b isn't made: read again, it isn't there)
    p.put(fact({ type: "edit", data: { entry: "a", text: "and again" } }));
    expect(since(p, first.last).ids).toEqual(["b", "t", "a"]);
  });

  it("stamps nothing for a fact that changes no entry, nor one that doesn't check", () => {
    const p = new LocalProjection();
    p.put(fact({ type: "create", data: { entry: "a", text: "a" } }));
    const { last } = since(p, 0);
    p.put(fact({ type: "pin", data: { entry: "a", thread: null, until: null } }));
    p.put({ ...fact({ type: "edit", data: { entry: "a", text: "x" } }), data: { nope: true } } as unknown as Ev);
    expect(since(p, last).ids).toEqual([]);
  });
});
