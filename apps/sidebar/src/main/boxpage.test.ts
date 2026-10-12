import { describe, expect, it } from "vitest";
import { boxPage } from "./boxpage";

interface Item {
  title: string;
  detail: string;
  named?: boolean;
}

/** The box's own matching, run on `items` as its page runs it (picking, or naming). */
function matcher(items: Item[], kind: "pick" | "name"): (q: string) => string[] {
  const script = /let show=null[\s\S]*?(?=window\.box\.onShow)/.exec(boxPage("Inter"))?.[0] ?? "";
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the page's own script, as shipped
  const make = new Function(
    "items",
    "kind",
    `${script.replace("let show=null", "let show={kind,items}")}
     return (q) => matches(q).all.map((it) => (it.create ? "[new]" : it.title));`,
  ) as (items: Item[], kind: string) => (q: string) => string[];
  return make(items, kind);
}

// As the box lists them: the most recent first.
const ITEMS: Item[] = [
  { title: "Arc, Generalization blog post draft", detail: "10:40, Home" },
  { title: "Groceries", detail: "Recipes", named: true },
  { title: "about the blog", detail: "", named: true },
  { title: "generalization blog post", detail: "", named: true },
  { title: "Good blog posts", detail: "", named: true },
];

describe("the pedal box's list, as typed", () => {
  const pick = matcher(ITEMS, "pick");

  it("ranks as the finder does: a few letters of a name find it, a name ahead of a window's title", () => {
    const list = pick("blog post");
    expect(list.slice(0, 2)).toContain("generalization blog post");
    expect(list.indexOf("generalization blog post")).toBeLessThan(list.indexOf("Arc, Generalization blog post draft"));
    expect(pick("gen blog")[0]).toBe("generalization blog post");
    expect(pick("groc")[0]).toBe("Groceries");
  });

  it("one called just that comes first", () => {
    expect(pick("good blog posts")[0]).toBe("Good blog posts");
  });

  it("one word narrows: a new task by it comes last", () => {
    expect(pick("blog").at(-1)).toBe("[new]");
    expect(pick("blog")[0]).not.toBe("[new]");
  });

  it("words are a name: a new task by them after the titles whose words they start, before the rest", () => {
    expect(pick("weekly review")).toEqual(["[new]"]);
    const list = pick("blog post");
    expect(list.indexOf("[new]")).toBe(3);
  });

  it("a slip is forgiven, behind real matches", () => {
    expect(pick("grocereis")).toContain("Groceries");
  });

  it("naming offers no new task: the name typed is it", () => {
    expect(matcher(ITEMS, "name")("weekly review")).not.toContain("[new]");
  });
});
