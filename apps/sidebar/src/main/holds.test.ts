import { describe, expect, it } from "vitest";
import { Holds } from "./holds";

describe("holding the screen's record", () => {
  it("holds while any reason does, saying so only when that changes", () => {
    const said: boolean[] = [];
    const h = new Holds((on) => said.push(on));
    h.set("private", true);
    h.set("box", true);
    h.set("private", false);
    h.set("box", false);
    h.set("box", false);
    expect(said).toEqual([true, false]);
  });
});
