import { describe, expect, it } from "vitest";
import { fromTheApp, readGo, scripted } from "./prompt.ts";

describe("reading #name at the start of a prompt", () => {
  it("reads a name, a quoted one, a path and #/name, with the rest kept for Claude", () => {
    expect(readGo("#sidebar fix the pedal box")).toEqual({
      path: ["sidebar"],
      relative: false,
      exact: false,
      rest: "fix the pedal box",
    });
    expect(readGo('  #"get in shape"')).toEqual({ path: ["get in shape"], relative: false, exact: true, rest: "" });
    expect(readGo('#"get in shape"/runs\nhow far?')?.path).toEqual(["get in shape", "runs"]);
    expect(readGo("#/claude hook")).toMatchObject({ path: ["claude"], relative: true, rest: "hook" });
  });

  it("leaves headings, issue numbers and anything else alone", () => {
    expect(readGo("# Title")).toBeNull();
    expect(readGo("#123 is failing")).toBeNull();
    expect(readGo("fix #sidebar")).toBeNull();
    expect(readGo('#"unclosed')).toBeNull();
    expect(readGo("#a/")).toBeNull();
    expect(readGo('#a"b')).toBeNull();
  });
});

describe("what the hook stays out of", () => {
  it("knows what the app sends from what you type", () => {
    expect(fromTheApp("<task-notification>\n<task-id>x</task-id>")).toBe(true);
    expect(fromTheApp("<agent-message from=x>")).toBe(true);
    expect(fromTheApp("make the <div> wider")).toBe(false);
  });

  it("leaves scripts alone, and itself when turned off", () => {
    expect(scripted({ CLAUDE_CODE_ENTRYPOINT: "cli" })).toBe(false);
    expect(scripted({ CLAUDE_CODE_ENTRYPOINT: "claude-desktop" })).toBe(false);
    expect(scripted({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" })).toBe(true);
    expect(scripted({ CLAUDE_CODE_ENTRYPOINT: "sdk-ts" })).toBe(true);
    expect(scripted({ CLAUDE_THREAD: "off" })).toBe(true);
  });
});
