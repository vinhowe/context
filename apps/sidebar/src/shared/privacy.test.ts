import { describe, expect, it } from "vitest";
import { newId } from "./ids";
import { localModel, type Draft, type Model } from "./model";

let clock = Date.parse("2026-12-01T12:00:00.000Z");

function build(...drafts: Draft[]): Model {
  const m = localModel();
  for (const d of drafts) {
    clock += 60_000;
    m.apply({ id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "t", ...d });
  }
  return m;
}

describe("stable Thread N ordinals and scoped privacy", () => {
  it("assigns stable 1-based named ordinals that never shift on rename or delete", () => {
    const m = build(
      { type: "create", data: { entry: "a", text: "alpha" } },
      { type: "title", data: { entry: "a", title: "Alpha" } },
      { type: "create", data: { entry: "b", text: "beta" } },
      { type: "title", data: { entry: "b", title: "Beta" } },
      { type: "create", data: { entry: "c", text: "gamma" } },
      { type: "title", data: { entry: "c", title: "Gamma" } },
      { type: "title", data: { entry: "b", title: "Beta Renamed" } },
      { type: "delete", data: { entry: "a" } },
    );

    expect(m.namedOrdinal("a")).toBe(1);
    expect(m.namedOrdinal("b")).toBe(2);
    expect(m.namedOrdinal("c")).toBe(3);
    expect(m.privacy.genericLabel(m, "b")).toBe("Thread 2");
    expect(m.privacy.genericLabel(m, "c")).toBe("Thread 3");
  });

  it("excludes buffer entries from named ordinals and assigns ordinal on first non-empty title", () => {
    const m = build(
      { type: "create", data: { entry: "buf", text: "draft" } },
      { type: "buffer", data: { thread: "buf", span: "day", of: "2026-12-01" } },
      { type: "create", data: { entry: "plain", text: "initially untitled" } },
      { type: "create", data: { entry: "first", text: "named first" } },
      { type: "title", data: { entry: "first", title: "First" } },
      { type: "title", data: { entry: "plain", title: "Named Second" } },
    );

    expect(m.namedOrdinal("buf")).toBeUndefined();
    expect(m.namedOrdinal("first")).toBe(1);
    expect(m.namedOrdinal("plain")).toBe(2);
    expect(m.privacy.genericLabel(m, "first")).toBe("Thread 1");
    expect(m.privacy.genericLabel(m, "plain")).toBe("Thread 2");
  });

  it("tracks rootOf and scopeOf for private roots and descendants", () => {
    const m = build(
      { type: "create", data: { entry: "p1", text: "secret 1" } },
      { type: "title", data: { entry: "p1", title: "Secret One" } },
      { type: "create", data: { entry: "p1c", text: "child note" } },
      { type: "file", data: { entry: "p1c", thread: "p1" } },
      { type: "create", data: { entry: "p2", text: "secret 2" } },
      { type: "title", data: { entry: "p2", title: "Secret Two" } },
      { type: "create", data: { entry: "p2c", text: "other child" } },
      { type: "file", data: { entry: "p2c", thread: "p2" } },
      { type: "private", data: { thread: "p1", on: true } },
      { type: "private", data: { thread: "p2", on: true } },
    );

    expect(m.privacy.rootOf(m, "p1")).toBe("p1");
    expect(m.privacy.rootOf(m, "p1c")).toBe("p1");
    expect(m.privacy.rootOf(m, "p2c")).toBe("p2");

    const allHidden = m.privacy.scope(m);
    expect(allHidden.has("p1")).toBe(true);
    expect(allHidden.has("p1c")).toBe(true);
    expect(allHidden.has("p2")).toBe(true);
    expect(allHidden.has("p2c")).toBe(true);

    const p1Scope = m.privacy.scopeOf(m, ["p1"]);
    expect(p1Scope.has("p1")).toBe(true);
    expect(p1Scope.has("p1c")).toBe(true);
    expect(p1Scope.has("p2")).toBe(false);
    expect(p1Scope.has("p2c")).toBe(false);
  });
});
