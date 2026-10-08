import { describe, expect, it } from "vitest";
import { pedalAct } from "./pedals";

describe("the pedals", () => {
  it("with no box open, F13 makes a new task (its box opening) and F16 opens the picker", () => {
    expect(pedalAct(13, null)).toEqual({ close: false, act: "new" });
    expect(pedalAct(16, null)).toEqual({ close: false, act: "pick" });
  });

  it("with its own box open, a pedal closes it: F13's task unnamed, F16 out of tasks", () => {
    expect(pedalAct(13, "name")).toEqual({ close: true, act: "unnamed" });
    expect(pedalAct(16, "pick")).toEqual({ close: true, act: "untask" });
  });

  it("with the other's box open, that closes and the press does what it does", () => {
    expect(pedalAct(13, "pick")).toEqual({ close: true, act: "new" });
    expect(pedalAct(16, "name")).toEqual({ close: true, act: "pick" });
  });
});
