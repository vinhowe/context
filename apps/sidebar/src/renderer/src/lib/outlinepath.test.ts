import { describe, expect, it } from "vitest";
import { createClock } from "$tests/test-helpers";
import type { Model } from "$shared/model";
import {
  ancestorTrail,
  compactTrailLabel,
  formatQualifiedTitle,
  isAddressable,
  qualifiedParts,
  resolvePath,
  segmentLabel,
} from "./outlinepath";

const { makeModel: build } = createClock("2026-12-05T12:00:00.000Z", 60_000, "t");

describe("outlinepath", () => {
  it("treats titled, opened, and top-level containers as addressable, keeping plain child bullets local", () => {
    const m = build(
      { type: "create", data: { entry: "day", text: "Saturday, December 5, 2026" } },
      { type: "buffer", data: { thread: "day", span: "day", of: "2026-12-05" } },
      { type: "create", data: { entry: "legacy", text: "Groceries" } },
      { type: "create", data: { entry: "milk", text: "milk" } },
      { type: "file", data: { entry: "milk", thread: "legacy" } },
      { type: "create", data: { entry: "ctx", text: "Context app" } },
      { type: "title", data: { entry: "ctx", title: "Context app" } },
      { type: "create", data: { entry: "ideas", text: "ideas\nkeep primitives small" } },
      { type: "file", data: { entry: "ideas", thread: "ctx" } },
      { type: "create", data: { entry: "idea1", text: "faster sync" } },
      { type: "file", data: { entry: "idea1", thread: "ideas" } },
      { type: "create", data: { entry: "today_note", text: "[[ctx]] morning" } },
      { type: "file", data: { entry: "today_note", thread: "day" } },
      { type: "create", data: { entry: "sub", text: "sub-bullet" } },
      { type: "file", data: { entry: "sub", thread: "today_note" } },
    );

    expect(isAddressable(m, m.get("legacy")!)).toBe(true);
    expect(isAddressable(m, m.get("ctx")!)).toBe(true);
    expect(isAddressable(m, m.get("ideas")!)).toBe(false);
    expect(isAddressable(m, m.get("today_note")!)).toBe(false);
    expect(ancestorTrail(m, m.get("ideas")!).map((e) => e.id)).toEqual(["ctx"]);
    expect(ancestorTrail(m, m.get("idea1")!).map((e) => e.id)).toEqual(["ctx", "ideas"]);
    expect(ancestorTrail(m, m.get("idea1")!, "ctx").map((e) => e.id)).toEqual(["ideas"]);
    expect(ancestorTrail(m, m.get("ideas")!, "ctx")).toEqual([]);
    expect(ancestorTrail(m, m.get("today_note")!)).toEqual([]);
    expect(ancestorTrail(m, m.get("ctx")!)).toEqual([]);
  });

  it("qualifies nested titled and untitled entries outside their parent and caps long prose segments", () => {
    const m = build(
      { type: "create", data: { entry: "ctx", text: "# Context app" } },
      { type: "title", data: { entry: "ctx", title: "Context app" } },
      { type: "create", data: { entry: "agents", text: "# agents" } },
      { type: "title", data: { entry: "agents", title: "agents" } },
      { type: "file", data: { entry: "agents", thread: "ctx" } },
      { type: "create", data: { entry: "sub", text: "# runs" } },
      { type: "title", data: { entry: "sub", title: "runs" } },
      { type: "file", data: { entry: "sub", thread: "agents" } },
      {
        type: "create",
        data: { entry: "prose", text: "The anxiety of course is that if I say lasts a day it clogs" },
      },
      { type: "create", data: { entry: "child", text: "# child" } },
      { type: "title", data: { entry: "child", title: "child" } },
      { type: "file", data: { entry: "child", thread: "prose" } },
    );

    const qual = (id: string, ctx?: string): string => formatQualifiedTitle(qualifiedParts(m, m.get(id)!, ctx));
    expect(qual("ctx")).toBe("Context app");
    expect(qual("agents")).toBe("Context app / agents");
    expect(qual("agents", "ctx")).toBe("agents");
    expect(qual("sub")).toBe("Context app / agents / runs");
    expect(qual("sub", "ctx")).toBe("agents / runs");
    expect(qual("sub", "agents")).toBe("runs");
    expect(qualifiedParts(m, m.get("sub")!)).toEqual({ trail: ["Context app", "agents"], leaf: "runs" });
    expect(compactTrailLabel([])).toBe("");
    expect(compactTrailLabel(["Context app"])).toBe("Context app");
    expect(compactTrailLabel(["actualization", "Context app"])).toBe("… / Context app");
    expect(compactTrailLabel(["root", "actualization", "Context app"])).toBe("… / Context app");
    expect(segmentLabel(m.get("prose")!).length).toBeLessThanOrEqual(32);
    expect(segmentLabel(m.get("prose")!).endsWith("…")).toBe(true);
    expect(qual("child")).toBe(`${segmentLabel(m.get("prose")!)} / child`);
  });

  function seedHierarchy(): { m: Model; roots: ReturnType<Model["get"]>[] } {
    const m = build(
      { type: "create", data: { entry: "ctx", text: "Context app" } },
      { type: "title", data: { entry: "ctx", title: "Context app" } },
      { type: "create", data: { entry: "ideas", text: "ideas" } },
      { type: "file", data: { entry: "ideas", thread: "ctx" } },
      { type: "create", data: { entry: "empty", text: "bugs" } },
      { type: "file", data: { entry: "empty", thread: "ctx" } },
      { type: "create", data: { entry: "sub", text: "shortcuts" } },
      { type: "file", data: { entry: "sub", thread: "ideas" } },
      { type: "create", data: { entry: "res", text: "Research" } },
      { type: "title", data: { entry: "res", title: "Research" } },
      { type: "create", data: { entry: "res_ideas", text: "ideas" } },
      { type: "file", data: { entry: "res_ideas", thread: "res" } },
    );
    return { m, roots: [m.get("ctx")!, m.get("res")!] };
  }

  it("lists children on trailing slash", () => {
    const { m, roots } = seedHierarchy();
    const validRoots = roots.filter((r): r is NonNullable<typeof r> => !!r);
    const listed = resolvePath(m, "ctx/", { roots: validRoots })!;
    expect(listed.matches.map((x) => x.entry.id)).toEqual(["ideas", "empty"]);
    expect(listed.matches[0]!.trail.map((t) => t.id)).toEqual(["ctx"]);
  });

  it("scopes fuzzy leaf matches to the matched parent and suppresses create on exact leaf", () => {
    const { m, roots } = seedHierarchy();
    const validRoots = roots.filter((r): r is NonNullable<typeof r> => !!r);
    const hit = resolvePath(m, "ctx/id", { roots: validRoots })!;
    expect(hit.matches.map((x) => x.entry.id)).toEqual(["ideas"]);
    expect(hit.create!.names).toEqual(["id"]);
    expect(hit.create!.parent!.id).toBe("ctx");

    const exact = resolvePath(m, "ctx/ideas", { roots: validRoots })!;
    expect(exact.matches.map((x) => x.entry.id)).toEqual(["ideas"]);
    expect(exact.create).toBeUndefined();
  });

  it("supports multi-level paths and leading-slash relative paths", () => {
    const { m, roots } = seedHierarchy();
    const validRoots = roots.filter((r): r is NonNullable<typeof r> => !!r);
    const deep = resolvePath(m, "ctx/id/sh", { roots: validRoots });
    expect(deep?.matches.map((x) => x.entry.id)).toEqual(["sub"]);
    expect(deep?.matches[0]?.trail.map((t) => t.id)).toEqual(["ctx", "ideas"]);

    const rel = resolvePath(m, "/bug", { roots: validRoots, current: m.get("ctx")! });
    expect(rel?.matches.map((x) => x.entry.id)).toEqual(["empty"]);
  });

  it("offers creating missing multi-segment suffixes under the deepest existing ancestor", () => {
    const { m, roots } = seedHierarchy();
    const validRoots = roots.filter((r): r is NonNullable<typeof r> => !!r);

    const leafOnly = resolvePath(m, "ctx / ideas / onboarding", { roots: validRoots })!;
    expect(leafOnly.matches).toEqual([]);
    expect(leafOnly.create!.names).toEqual(["onboarding"]);
    expect(leafOnly.create!.parent!.id).toBe("ideas");
    expect(leafOnly.create!.trail!.map((t) => t.id)).toEqual(["ctx", "ideas"]);

    const twoMissing = resolvePath(m, "ctx / design / onboarding", { roots: validRoots })!;
    expect(twoMissing.matches).toEqual([]);
    expect(twoMissing.create!.names).toEqual(["design", "onboarding"]);
    expect(twoMissing.create!.parent!.id).toBe("ctx");
    expect(twoMissing.create!.trail!.map((t) => t.id)).toEqual(["ctx"]);
  });

  it("offers creating all-new roots, relative missing paths, and ignores incomplete slashes", () => {
    const { m, roots } = seedHierarchy();
    const validRoots = roots.filter((r): r is NonNullable<typeof r> => !!r);

    const allNew = resolvePath(m, "alpha / beta / gamma", { roots: validRoots })!;
    expect(allNew.matches).toEqual([]);
    expect(allNew.create!.names).toEqual(["alpha", "beta", "gamma"]);
    expect(allNew.create!.parent).toBeUndefined();

    const relMissing = resolvePath(m, "/design/onboarding", { roots: validRoots, current: m.get("ctx")! })!;
    expect(relMissing.create!.names).toEqual(["design", "onboarding"]);
    expect(relMissing.create!.parent!.id).toBe("ctx");

    expect(resolvePath(m, "ctx / design /", { roots: validRoots })!.create).toBeUndefined();
    expect(resolvePath(m, "alpha/", { roots: validRoots })!.create).toBeUndefined();
    expect(resolvePath(m, "ctx//onboarding", { roots: validRoots })!.create).toBeUndefined();
  });
});
