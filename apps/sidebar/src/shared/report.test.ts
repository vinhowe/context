import { describe, expect, it } from "vitest";
import { Model, type Draft } from "./model";
import { askAt, cohereDrafts, reportDrafts } from "./report";
import { inverseOf } from "./undo";
import { newId } from "./ids";

let clock = Date.parse("2026-10-30T15:00:00Z");
function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 1000;
    m.apply({ id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device: "mac", ...d });
  }
}
const AT = "2026-10-30T20:00:00.000Z";

function card(): Model {
  const m = new Model();
  apply(m, { type: "create", data: { entry: "a", text: "a card" } });
  return m;
}

describe("report", () => {
  it("keeps one per day, the latest said; empty takes it away", () => {
    const m = card();
    apply(m, ...reportDrafts(m, "a", "2026-10-29", "foggy, then clear"));
    apply(m, ...reportDrafts(m, "a", "2026-10-30", "nothing"), ...reportDrafts(m, "a", "2026-10-30", "calmer"));
    expect(m.reports.of("a")).toEqual([
      { day: "2026-10-30", words: "calmer" },
      { day: "2026-10-29", words: "foggy, then clear" },
    ]);
    apply(m, ...reportDrafts(m, "a", "2026-10-29", ""));
    expect(m.reports.of("a").map((r) => r.day)).toEqual(["2026-10-30"]);
    expect(m.get("a")?.text).toBe("a card");
  });

  it("answers a reminder, and the device that said it is the one to ask", () => {
    const m = card();
    apply(m, { type: "remind", data: { entry: "a", at: AT } });
    expect(m.reports.reminder("a")).toEqual({ at: AT, device: "mac" });
    apply(m, ...reportDrafts(m, "a", "2026-10-30", "calmer"));
    expect(m.reports.reminder("a")).toBeUndefined();
  });

  it("is undone, words and reminder both", () => {
    const m = card();
    apply(m, ...reportDrafts(m, "a", "2026-10-30", "first"), { type: "remind", data: { entry: "a", at: AT } });
    const batch = reportDrafts(m, "a", "2026-10-30", "second");
    const inverse = inverseOf(batch, m);
    apply(m, ...batch);
    expect(m.reports.reminder("a")).toBeUndefined();
    apply(m, ...(inverse ?? []));
    expect(m.reports.on("a", "2026-10-30")).toBe("first");
    expect(m.reports.reminder("a")?.at).toBe(AT);
  });

  it("says nothing of a reminder when none stands", () => {
    const m = card();
    expect(reportDrafts(m, "a", "2026-10-30", "x").map((d) => d.type)).toEqual(["report"]);
  });

  it("ignores what the model doesn't know", () => {
    const m = card();
    apply(m, ...reportDrafts(m, "zz", "2026-10-30", "x"));
    expect(m.reports.of("zz")).toEqual([]);
  });
});

describe("cohering asks", () => {
  const DAY = "2026-10-30";
  const afternoon = new Date(2026, 9, 30, 14, 0);

  it("sets tonight with the cohere, or an hour on when tonight's nearer", () => {
    const m = card();
    const ds = cohereDrafts(m, { entry: "a", day: DAY, on: true }, afternoon);
    expect(ds[1]).toEqual({ type: "remind", data: { entry: "a", at: new Date(2026, 9, 30, 20).toISOString() } });
    expect(askAt(new Date(2026, 9, 30, 19, 30))).toEqual(new Date(2026, 9, 30, 20, 30));
  });

  it("leaves one standing as it is, and takes it back with the card", () => {
    const m = card();
    apply(m, { type: "remind", data: { entry: "a", at: AT } });
    expect(cohereDrafts(m, { entry: "a", day: DAY, on: true }, afternoon).map((d) => d.type)).toEqual(["cohere"]);
    apply(
      m,
      ...cohereDrafts(m, { entry: "a", day: DAY, on: true }, afternoon),
      ...cohereDrafts(m, { entry: "a", day: DAY, on: false }),
    );
    expect(m.reports.reminder("a")).toBeUndefined();
  });
});
