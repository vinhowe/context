import { describe, expect, it } from "vitest";
import type { DayRow } from "$shared/daytime";
import { orderAfter, unitsOf } from "./alongside";

const row = (id: string): DayRow => ({ id, title: id, length: 60 });
/** Blog leads a group with Read. */
const GROUPS = new Map([["blog", [row("blog"), row("read")]]]);

describe("rows planned alongside, in the day's order", () => {
  it("a lead and the rows with it are one unit; the rest, one each", () => {
    expect(unitsOf(["run", "blog", "read", "lunch"], GROUPS)).toEqual([["run"], ["blog", "read"], ["lunch"]]);
  });

  it("a row put with another goes right after it and those already with it", () => {
    expect(orderAfter(["mail", "run", "blog", "read", "lunch"], ["mail"], "blog", GROUPS)).toEqual([
      "run",
      "blog",
      "read",
      "mail",
      "lunch",
    ]);
    expect(orderAfter(["run", "lunch", "mail"], ["mail"], "run", new Map())).toEqual(["run", "mail", "lunch"]);
    expect(orderAfter(["a", "b", "c", "d"], ["d", "b"], "a", new Map())).toEqual(["a", "d", "b", "c"]);
  });
});
