import { describe, expect, it } from "vitest";
import { newId } from "./ids";
import { type Model, type Draft } from "./model";
import { agoWords, byName, nameContext, sharedNames } from "./names";
import { localModel } from "$shared/livestore/local";

let clock = Date.parse("2026-10-12T15:00:00.000Z");
function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 60_000;
    m.apply({ id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
}
const thread = (m: Model, entry: string, text: string, parent?: string): void => {
  apply(m, { type: "create", data: { entry, text } }, { type: "open", data: { entry } });
  if (parent) apply(m, { type: "file", data: { entry, thread: parent } });
};

describe("names find, ids identify", () => {
  it("a whole name, case and spacing aside: one is it, several are offered, the latest first", () => {
    const m = localModel();
    thread(m, "home", "Home");
    thread(m, "work", "Work");
    thread(m, "g1", "Groceries", "home");
    thread(m, "g2", "groceries ", "work");
    thread(m, "blog", "Blog  post");
    expect(byName(m, "blog post")).toEqual({ one: m.get("blog") });
    const two = byName(m, "GROCERIES");
    expect("several" in two && two.several.map((t) => t.id)).toEqual(["g2", "g1"]);
    expect(byName(m, "grocer")).toEqual({ none: true });
  });

  it("tells two of a name apart by where each lives and when it was last active", () => {
    const m = localModel();
    thread(m, "home", "Home");
    thread(m, "g1", "Groceries", "home");
    thread(m, "g2", "Groceries");
    const now = clock + 3 * 86_400_000;
    expect(nameContext(m, m.get("g1") ?? fail(), now)).toBe("in Home, 3 days ago");
    expect(nameContext(m, m.get("g2") ?? fail(), now)).toBe("3 days ago");
    thread(m, "work", "Work");
    thread(m, "shop", "Shop");
    apply(m, { type: "file", data: { entry: "g1", thread: "work" } });
    expect(nameContext(m, m.get("g1") ?? fail(), now)).toBe("in Home and Work, 3 days ago");
    apply(m, { type: "file", data: { entry: "g1", thread: "shop" } });
    expect(nameContext(m, m.get("g1") ?? fail(), now)).toBe("in Home and 2 more, 3 days ago");
    expect(sharedNames([m.get("g1"), m.get("g2"), m.get("home")].flatMap((e) => (e ? [e] : [])))).toEqual(
      new Set(["groceries"]),
    );
  });

  it("says how long ago in words", () => {
    const at = "2026-10-12T15:00:00.000Z";
    const t = Date.parse(at);
    expect([0, 61, 7200, 86_400, 86_400 * 15].map((s) => agoWords(at, t + s * 1000))).toEqual([
      "just now",
      "1 minute ago",
      "2 hours ago",
      "1 day ago",
      "2 weeks ago",
    ]);
  });
});

function fail(): never {
  throw new Error("missing");
}
