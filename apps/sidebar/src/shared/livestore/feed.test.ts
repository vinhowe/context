import { describe, expect, it } from "vitest";
import { LocalProjection } from "./local";
import { FactFeed, type ReadRows } from "./feed";

/** A stand-in for the `facts` table: rows by rowid, as SQLite hands them out. */
function table() {
  let rows: { r: number; id: string; data: string; type: string }[] = [];
  let next = 1;
  const read: ReadRows = (sql, bind) => {
    const r = bind.r ?? 0;
    const base = (x: (typeof rows)[number]) => ({ ...x, at: "2026-11-24T10:00:00Z", actor: "you", device: "mac" });
    if (sql.includes("rowid = $r")) return rows.filter((x) => x.r === r).map(base);
    return rows.filter((x) => x.r > r).map(base);
  };
  const add = (id: string, text: string) =>
    rows.push({ r: next++, id, type: "create", data: JSON.stringify({ entry: id, text }) });
  /** A rebase: rows from `from` on taken out, and given back after the new ones. */
  const rebase = (from: string, ...fresh: [string, string][]) => {
    const i = rows.findIndex((x) => x.id === from);
    const moved = rows.slice(i);
    rows = rows.slice(0, i);
    next = (rows.at(-1)?.r ?? 0) + 1;
    for (const [id, text] of fresh) add(id, text);
    for (const m of moved) rows.push({ ...m, r: next++ });
  };
  const bad = (id: string, data: string) => rows.push({ r: next++, id, type: "create", data });
  return { read, add, rebase, bad };
}

const texts = (f: FactFeed) => [...f.model.entries.values()].map((e) => e.text);

describe("FactFeed", () => {
  it("reads rows into the Model as they come, each once", () => {
    const t = table();
    const feed = new FactFeed(t.read, () => new LocalProjection());
    t.add("a", "one");
    expect(feed.catchUp()).toEqual({ changed: true, rebuilt: false });
    expect(feed.catchUp()).toEqual({ changed: false, rebuilt: false });
    t.add("b", "two");
    feed.catchUp();
    expect(texts(feed)).toEqual(["one", "two"]);
  });

  it("builds the Model again when a rebase moved the row it read last", () => {
    const t = table();
    const feed = new FactFeed(t.read, () => new LocalProjection());
    t.add("a", "one");
    t.add("mine", "mine");
    feed.catchUp();
    t.rebase("mine", ["theirs", "theirs"]);
    expect(feed.catchUp()).toEqual({ changed: true, rebuilt: true });
    expect(feed.facts.map((f) => f.id)).toEqual(["a", "theirs", "mine"]);
  });

  it("skips a row it can't read, and goes on", () => {
    const t = table();
    const feed = new FactFeed(t.read, () => new LocalProjection());
    t.bad("torn", "{not json");
    t.bad("odd", JSON.stringify({ entry: 5 }));
    t.add("a", "one");
    feed.catchUp();
    expect(feed.facts.map((f) => f.id)).toEqual(["a"]);
  });
});
