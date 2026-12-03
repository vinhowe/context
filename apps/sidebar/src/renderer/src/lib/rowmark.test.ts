import { describe, expect, it } from "vitest";
import { bulletMark, isLineSelected, rowRadiusClass } from "./rowmark";
import { rowTint } from "./stance";

describe("outline row highlight while writing a new row", () => {
  it("highlights the selected line when not writing a new row", () => {
    expect(isLineSelected("t/a", { selKey: "t/a", writingNew: false })).toBe(true);
    expect(isLineSelected("t/b", { selKey: "t/a", writingNew: false })).toBe(false);
  });

  it("clears the highlight from the previous line (and any range) while a new inline row is open", () => {
    const range = new Set(["t/a", "t/b"]);
    expect(isLineSelected("t/a", { selKey: "t/a", writingNew: true, range })).toBe(false);
    expect(isLineSelected("t/b", { selKey: "t/a", writingNew: true, range })).toBe(false);
    expect(isLineSelected("section:today", { selKey: "section:today", writingNew: true })).toBe(false);
  });

  it("restores the previous line highlight when abandoning an empty new row", () => {
    expect(isLineSelected("t/a", { selKey: "t/a", writingNew: true })).toBe(false);
    expect(isLineSelected("t/a", { selKey: "t/a", writingNew: false })).toBe(true);
  });

  it("moves highlight to the newly committed row after keeping a new row", () => {
    expect(isLineSelected("t/a", { selKey: "t/new", writingNew: false })).toBe(false);
    expect(isLineSelected("t/new", { selKey: "t/new", writingNew: false })).toBe(true);
  });

  it("keeps visual range highlights in normal mode when not writing a new row", () => {
    const range = new Set(["t/a", "t/b"]);
    expect(isLineSelected("t/b", { selKey: "t/a", writingNew: false, range })).toBe(true);
    expect(isLineSelected("t/c", { selKey: "t/a", writingNew: false, range })).toBe(false);
  });
});

describe("bulletMark and rowTint", () => {
  it("marks focused vs unfocused selected bullets and leaves unselected bullets unmarked", () => {
    expect(bulletMark(false, true)).toBeUndefined();
    expect(bulletMark(false, false)).toBeUndefined();
    expect(bulletMark(true, true)).toBe("focused");
    expect(bulletMark(true, false)).toBe("selected");
  });

  it("applies sculpted selection surfaces for focused, unfocused, and VISUAL rows and none at rest", () => {
    expect(rowTint(undefined, false, true)).toBe("");
    expect(rowTint(null, true, true)).toBe("surface-row-selected");
    expect(rowTint(null, true, false)).toBe("surface-row-selected-muted");
    expect(rowTint(null, true, true, true)).toBe("surface-row-visual");
  });

  it("fuses contiguous VISUAL range rows into one squircle capsule", () => {
    const rows = [{ key: "a" }, { key: "b" }, { key: "c" }, { key: "d" }];
    const range = new Set(["b", "c"]);
    expect(rowRadiusClass(rows, 0, range)).toBe("rounded-control");
    expect(rowRadiusClass(rows, 1, range)).toBe("rounded-t-control rounded-b-none");
    expect(rowRadiusClass(rows, 2, range)).toBe("rounded-t-none rounded-b-control");
    expect(rowRadiusClass(rows, 3, range)).toBe("rounded-control");
  });

  it("uses stronger stance tint when selected and resting stance tint when not", () => {
    const resting = rowTint(3, false, true);
    const active = rowTint(3, true, true);
    expect(resting).not.toBe("");
    expect(active).not.toBe("");
    expect(active).not.toBe(resting);
  });
});
