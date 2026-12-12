import { describe, expect, it } from "vitest";
import { newId } from "./ids";
import { localModel, type Draft, type Model } from "./model";
import { inheritPrivateThreads, unmarkedPrivateChildThreads } from "./privacy";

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

  it("auto-marks full threads created or promoted inside a private thread without touching plain bullets or un-privatized threads", () => {
    const m = build(
      { type: "create", data: { entry: "priv", text: "secret root" } },
      { type: "title", data: { entry: "priv", title: "Private Root" } },
      { type: "private", data: { thread: "priv", on: true } },
      { type: "create", data: { entry: "bullet", text: "plain bullet inside" } },
      { type: "file", data: { entry: "bullet", thread: "priv" } },
      { type: "create", data: { entry: "unpriv", text: "explicitly unprivatized" } },
      { type: "title", data: { entry: "unpriv", title: "Shared Child" } },
      { type: "file", data: { entry: "unpriv", thread: "priv" } },
    );

    // 1. New sub-thread directly inside private thread.
    const subDrafts = inheritPrivateThreads(m, [
      { type: "create", data: { entry: "sub", text: "# Sub" } },
      { type: "title", data: { entry: "sub", title: "Sub" } },
      { type: "file", data: { entry: "sub", thread: "priv" } },
      { type: "open", data: { entry: "sub" } },
    ]);
    expect(subDrafts).toContainEqual({ type: "private", data: { thread: "sub", on: true } });

    // 2. Nested path creation (`priv / a / b`) marks every created segment private.
    const pathDrafts = inheritPrivateThreads(m, [
      { type: "create", data: { entry: "a", text: "# A" } },
      { type: "title", data: { entry: "a", title: "A" } },
      { type: "file", data: { entry: "a", thread: "priv" } },
      { type: "create", data: { entry: "b", text: "# B" } },
      { type: "title", data: { entry: "b", title: "B" } },
      { type: "file", data: { entry: "b", thread: "a" } },
    ]);
    expect(pathDrafts).toContainEqual({ type: "private", data: { thread: "a", on: true } });
    expect(pathDrafts).toContainEqual({ type: "private", data: { thread: "b", on: true } });

    // 3. Inline `# Title` filed under a plain bullet inside a private thread inherits privacy.
    const deepDrafts = inheritPrivateThreads(m, [
      { type: "create", data: { entry: "deep", text: "# Deep" } },
      { type: "title", data: { entry: "deep", title: "Deep" } },
      { type: "file", data: { entry: "deep", thread: "bullet" } },
    ]);
    expect(deepDrafts).toContainEqual({ type: "private", data: { thread: "deep", on: true } });

    // 4. Plain bullet inside a private thread is NOT marked with an explicit `private` fact.
    const plainDrafts = inheritPrivateThreads(m, [
      { type: "create", data: { entry: "note", text: "just a note" } },
      { type: "file", data: { entry: "note", thread: "priv" } },
    ]);
    expect(plainDrafts.some((d) => d.type === "private")).toBe(false);

    // 5. Promoting an existing plain bullet inside private scope to a named thread marks it private.
    const promoteDrafts = inheritPrivateThreads(m, [
      { type: "edit", data: { entry: "bullet", text: "# Promoted" } },
      { type: "title", data: { entry: "bullet", title: "Promoted" } },
    ]);
    expect(promoteDrafts).toContainEqual({ type: "private", data: { thread: "bullet", on: true } });

    // 6. Renaming an already-titled thread that lacks `privacy.has` does NOT re-force it private.
    const renameExisting = inheritPrivateThreads(m, [{ type: "title", data: { entry: "unpriv", title: "Renamed" } }]);
    expect(renameExisting.some((d) => d.type === "private")).toBe(false);

    // 7. Split-off from entries inside a private thread inherits privacy.
    const splitDrafts = inheritPrivateThreads(m, [
      { type: "create", data: { entry: "split", text: "# Split" } },
      { type: "title", data: { entry: "split", title: "Split" } },
      { type: "open", data: { entry: "split" } },
      { type: "file", data: { entry: "bullet", thread: "split" } },
    ]);
    expect(splitDrafts).toContainEqual({ type: "private", data: { thread: "split", on: true } });
  });

  it("finds unmarked live full threads inside private scope for backfill while skipping bullets, buffers, and explicitly un-privatized threads", () => {
    const m = build(
      { type: "create", data: { entry: "priv", text: "secret root" } },
      { type: "title", data: { entry: "priv", title: "Private Root" } },
      { type: "private", data: { thread: "priv", on: true } },
      { type: "create", data: { entry: "plain", text: "just a bullet" } },
      { type: "file", data: { entry: "plain", thread: "priv" } },
      { type: "create", data: { entry: "child-titled", text: "# Nested" } },
      { type: "title", data: { entry: "child-titled", title: "Nested" } },
      { type: "file", data: { entry: "child-titled", thread: "priv" } },
      { type: "create", data: { entry: "grandchild-open", text: "pursuit" } },
      { type: "open", data: { entry: "grandchild-open" } },
      { type: "file", data: { entry: "grandchild-open", thread: "child-titled" } },
      { type: "create", data: { entry: "already-priv", text: "# Already" } },
      { type: "title", data: { entry: "already-priv", title: "Already" } },
      { type: "file", data: { entry: "already-priv", thread: "priv" } },
      { type: "private", data: { thread: "already-priv", on: true } },
      { type: "create", data: { entry: "deleted-child", text: "# Deleted" } },
      { type: "title", data: { entry: "deleted-child", title: "Deleted" } },
      { type: "file", data: { entry: "deleted-child", thread: "priv" } },
      { type: "delete", data: { entry: "deleted-child" } },
      { type: "create", data: { entry: "explicit-off", text: "# OptOut" } },
      { type: "title", data: { entry: "explicit-off", title: "OptOut" } },
      { type: "file", data: { entry: "explicit-off", thread: "priv" } },
    );

    expect(unmarkedPrivateChildThreads(m, new Set(["explicit-off"])).sort()).toEqual([
      "child-titled",
      "grandchild-open",
    ]);
  });
});
