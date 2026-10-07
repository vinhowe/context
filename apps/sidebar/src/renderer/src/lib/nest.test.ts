import { describe, expect, it } from "vitest";
import type { Entry, Id } from "$shared/model";
import { nestRecent } from "./recency";

/** Threads by id (only the id matters here), newest first, and who each is filed in. */
const threads = (...ids: string[]) => ids.map((id) => ({ id }) as Entry);
const filedIn =
  (map: Record<string, string[]>) =>
  (id: Id): readonly Id[] =>
    map[id] ?? [];
const shape = (r: { tops: Entry[]; under: Map<Id, Entry[]> }) => ({
  tops: r.tops.map((t) => t.id),
  under: Object.fromEntries([...r.under].map(([k, v]) => [k, v.map((t) => t.id)])),
});

describe("Recent's shape", () => {
  it("a thread with one parent in Recent shows under it; the parent once, where the newest shows", () => {
    const r = nestRecent(threads("kid", "other", "parent"), filedIn({ kid: ["parent"] }));
    expect(shape(r)).toEqual({ tops: ["parent", "other"], under: { parent: ["kid"] } });
  });

  it("and so on up, by the newest of each one's own", () => {
    const r = nestRecent(
      threads("grandkid", "a", "kid", "top", "sib"),
      filedIn({ grandkid: ["kid"], kid: ["top"], sib: ["top"] }),
    );
    expect(shape(r)).toEqual({ tops: ["top", "a"], under: { top: ["kid", "sib"], kid: ["grandkid"] } });
  });

  it("several parents, or a parent not in Recent: at the top", () => {
    const r = nestRecent(threads("both", "x", "y", "lone"), filedIn({ both: ["x", "y"], lone: ["elsewhere"] }));
    expect(shape(r)).toEqual({ tops: ["both", "x", "y", "lone"], under: {} });
  });

  it("where parents loop, none of the loop nests (and what's under them still does)", () => {
    const r = nestRecent(threads("a", "b", "c"), filedIn({ a: ["b"], b: ["a"], c: ["a"] }));
    expect(shape(r)).toEqual({ tops: ["a", "b"], under: { a: ["c"] } });
  });
});
