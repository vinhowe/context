import { describe, expect, it } from "vitest";
import type { Model } from "$shared/model";
import { inThreadOrder } from "$shared/threadorder";
import { createClock } from "$tests/test-helpers";
import { linksOf } from "./backlinks";
import { groupOutline } from "./crossposts";
import { buildRows, isGroup, isRow } from "./outline";
import { plainTitleOf, refLook, withRefs } from "./refchips";

const { makeModel: build } = createClock("2026-12-01T12:00:00.000Z", 60_000, "t");

describe("linksOf (Linked from)", () => {
  it("returns unfiled backlinks newest first and excludes entries already filed in the thread", () => {
    const m = build(
      { type: "create", data: { entry: "res", text: "research" } },
      { type: "create", data: { entry: "older", text: "early thought [[res]]" } },
      { type: "create", data: { entry: "filed", text: "already inside [[res]]" } },
      { type: "file", data: { entry: "filed", thread: "res" } },
      { type: "create", data: { entry: "newer", text: "today thought [[res]]" } },
    );
    const thread = m.get("res");
    expect(thread).toBeDefined();
    const sections = linksOf(m, thread!, new Set());
    expect(sections).toHaveLength(1);
    expect(sections[0]?.entries.map((e) => e.id)).toEqual(["newer", "older"]);
  });

  it("folds private backlinks under a collapsed Thread N GroupLine and reveals them on inline peek", () => {
    const m = build(
      { type: "create", data: { entry: "pub", text: "public hub" } },
      { type: "title", data: { entry: "pub", title: "Public Hub" } },
      { type: "create", data: { entry: "priv", text: "secret root" } },
      { type: "title", data: { entry: "priv", title: "Health Journal" } },
      { type: "create", data: { entry: "note", text: "mentions [[pub]] privately" } },
      { type: "file", data: { entry: "note", thread: "priv" } },
      { type: "private", data: { thread: "priv", on: true } },
    );
    const hidden = m.privacy.scope(m);
    const pub = m.get("pub")!;
    const sections = linksOf(m, pub, hidden);
    expect(sections).toHaveLength(1);
    expect(sections[0]?.entries.map((e) => e.id)).toEqual(["note"]);

    const seen = {
      members: (t: string) => m.members(t),
      inOrder: (t: string, es: readonly NonNullable<ReturnType<Model["get"]>>[]) => inThreadOrder(m, t, es),
      hidden,
    };
    const raw = buildRows(seen, pub, sections, { expanded: [], shut: [] });

    // Collapsed by default: shows discreet generic label "Thread 2", hides entry content.
    const collapsed = groupOutline(raw, { model: m, shut: [], hidden, peeked: new Set() });
    const grp = collapsed.find(isGroup);
    expect(grp).toBeDefined();
    expect(grp?.private).toBe(true);
    expect(grp?.expanded).toBe(false);
    expect(grp?.parents[0]?.title).toBe("Thread 2");
    expect(collapsed.filter((l) => isRow(l) && l.entry.id === "note")).toHaveLength(0);

    // Inline peek: expands in place, shows real title and private entry.
    const peeked = groupOutline(raw, { model: m, shut: [], hidden, peeked: new Set([grp!.key]) });
    const peekedGrp = peeked.find(isGroup);
    expect(peekedGrp?.private).toBe(true);
    expect(peekedGrp?.expanded).toBe(true);
    expect(peekedGrp?.parents[0]?.title).toBe("Health Journal");
    expect(peeked.filter((l) => isRow(l) && l.entry.id === "note")).toHaveLength(1);
  });

  it("masks [[ref]] chips to private threads as Thread N when hidden and unmasks when unlocked", () => {
    const m = build(
      { type: "create", data: { entry: "pub", text: "public" } },
      { type: "title", data: { entry: "pub", title: "Public" } },
      { type: "create", data: { entry: "priv", text: "secret" } },
      { type: "title", data: { entry: "priv", title: "Doctor Notes" } },
      { type: "private", data: { thread: "priv", on: true } },
    );
    const hidden = m.privacy.scope(m);

    const priv = m.get("priv")!;
    const masked = refLook(m, "priv", undefined, hidden);
    expect(masked?.title).toBe("Thread 2");
    expect(masked?.private).toBe(true);
    expect(plainTitleOf(m, priv, hidden)).toBe("Thread 2");

    const unlocked = refLook(m, "priv", undefined, new Set());
    expect(unlocked?.title).toBe("Doctor Notes");
    expect(unlocked?.private).toBeUndefined();
    expect(plainTitleOf(m, priv, new Set())).toBe("Doctor Notes");
  });

  it("auto-collapses parent bullets in Today that reference a hidden private thread and expands them on inline peek", () => {
    const m = build(
      { type: "create", data: { entry: "day", text: "Today" } },
      { type: "buffer", data: { thread: "day", span: "day", of: "2026-12-12" } },
      { type: "create", data: { entry: "priv", text: "secret" } },
      { type: "title", data: { entry: "priv", title: "Health Journal" } },
      { type: "private", data: { thread: "priv", on: true } },
      { type: "create", data: { entry: "refbullet", text: "[[priv]]" } },
      { type: "file", data: { entry: "refbullet", thread: "day" } },
      { type: "create", data: { entry: "child", text: "test" } },
      { type: "file", data: { entry: "child", thread: "refbullet" } },
    );
    const hidden = m.privacy.scope(m);
    const seen = {
      members: (t: string) => m.members(t),
      inOrder: (t: string, es: readonly NonNullable<ReturnType<Model["get"]>>[]) => inThreadOrder(m, t, es),
      hidden,
    };
    const todaySection = [{ section: "today" as const, entries: [...m.members("day")] }];

    // Collapsed by default even in a day section (`byDefault = true`).
    const collapsed = buildRows(seen, undefined, todaySection, { expanded: [], shut: [], peeked: new Set() });
    const refRow = collapsed.find((l) => isRow(l) && l.entry.id === "refbullet");
    expect(isRow(refRow) && refRow.private).toBe(true);
    expect(isRow(refRow) && refRow.expanded).toBe(false);
    expect(collapsed.some((l) => isRow(l) && l.entry.id === "child")).toBe(false);

    // Inline peek expands its children in place.
    const peeked = buildRows(seen, undefined, todaySection, {
      expanded: [],
      shut: [],
      peeked: new Set([refRow!.key]),
    });
    const peekedRow = peeked.find((l) => isRow(l) && l.entry.id === "refbullet");
    expect(isRow(peekedRow) && peekedRow.expanded).toBe(true);
    expect(peeked.some((l) => isRow(l) && l.entry.id === "child")).toBe(true);

    // Once unlocked (not hidden), expands normally in Today.
    const unlockedRows = buildRows({ ...seen, hidden: new Set() }, undefined, todaySection, {
      expanded: [],
      shut: [],
      peeked: new Set(),
    });
    expect(unlockedRows.some((l) => isRow(l) && l.entry.id === "child")).toBe(true);
  });

  it("collapses grandparents in [[ref]] chips while keeping the leaf and full-path tooltip intact", () => {
    const m = build(
      { type: "create", data: { entry: "a", text: "actualization" } },
      { type: "title", data: { entry: "a", title: "actualization" } },
      { type: "create", data: { entry: "b", text: "context app" } },
      { type: "title", data: { entry: "b", title: "context app" } },
      { type: "file", data: { entry: "b", thread: "a" } },
      { type: "create", data: { entry: "c", text: "pain points" } },
      { type: "title", data: { entry: "c", title: "pain points" } },
      { type: "file", data: { entry: "c", thread: "b" } },
    );
    const look = refLook(m, "c", undefined, new Set());
    expect(look?.trail).toEqual(["actualization", "context app"]);
    expect(look?.leaf).toBe("pain points");
    expect(look?.title).toBe("actualization / context app / pain points");

    const html = withRefs(m, "see [[c]]", undefined, new Set());
    expect(html).toContain('title="actualization / context app / pain points"');
    expect(html).toContain('<span class="path-trail-text">… / context app</span>');
    expect(html).toContain('<span class="path-leaf">pain points</span>');
  });
});
