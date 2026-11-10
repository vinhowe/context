import { describe, expect, it } from "vitest";
import type { Entry } from "$shared/model";
import { withHeadings } from "./headings";
import type { Line } from "./lines";
import { placedIn, withNewLine } from "./newline";

const row = (id: string, section: "week" | "plan", depth = 0): Line =>
  ({ key: `${section}:${id}:${depth}`, depth, section, entry: { id } as Entry }) as Line;

const rows = withHeadings([row("a", "week"), row("b", "week"), row("b1", "week", 1), row("p", "plan")], {
  folded: {},
  kept: ["week", "plan"],
  waiting: {},
});
const empty = { before: new Map(), after: [] };
const where = (adding: Parameters<typeof withNewLine>[2]["adding"]): number | "after" | undefined => {
  const out = withNewLine(empty, rows, { adding, asks: false });
  if (out.after.some((m) => "add" in m)) return "after";
  return [...out.before].find(([, ms]) => ms.some((m) => "add" in m))?.[0];
};

describe("a new line at Today", () => {
  it("o: under the row and what's open under it; O: above it; on the heading: first", () => {
    const at = (key: string) => rows.findIndex((l) => l.key === key);
    expect(where({ span: "week", at: "b" })).toBe(at("plan:p:0")); // (the Plan has no heading)
    expect(where({ span: "week", at: "b", before: true })).toBe(at("week:b:0"));
    expect(where({ span: "week" })).toBe(at("week:a:0"));
    expect(where({ span: "day", at: "p" })).toBe("after");
    expect(where(null)).toBeUndefined();
  });

  it("the new entry goes where the line was; at the end, no order's needed", () => {
    expect(placedIn(["a", "b", "c"], "n", { at: "a" })).toEqual(["a", "n", "b", "c"]);
    expect(placedIn(["a", "b", "c"], "n", { at: "b", before: true })).toEqual(["a", "n", "b", "c"]);
    expect(placedIn(["a", "b"], "n", {})).toEqual(["n", "a", "b"]);
    expect(placedIn(["a", "b"], "n", { at: "b" })).toBeUndefined();
    expect(placedIn([], "n", {})).toBeUndefined();
  });
});
