// The feature table stays honest: well-formed names, each once, every area used, and the finder's
// purposes the same as the ones the app opens it for (ui.svelte.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AREA_ORDER, AREAS, FEATURES, FINDER_PURPOSES, infoOf, isFeature } from "./features";

const SRC = join(import.meta.dirname, "..");

describe("the feature table", () => {
  it("names each feature once, in lower-case words", () => {
    const listed = Object.values(AREAS).flatMap((features) => Object.keys(features));
    expect(new Set(listed).size).toBe(listed.length);
    for (const f of FEATURES) expect(f).toMatch(/^[a-z]+(?:[.-][a-z]+)*$/);
  });

  it("says how each one is reached, and every area has some", () => {
    for (const f of FEATURES) expect(infoOf(f)?.how.trim()).toBeTruthy();
    for (const area of AREA_ORDER) expect(FEATURES.some((f) => infoOf(f)?.area === area)).toBe(true);
  });

  it("has every way a finder opening ends, for every purpose", () => {
    for (const purpose of Object.keys(FINDER_PURPOSES))
      for (const end of ["pick", "create", "cancel"]) expect(isFeature(`finder.${purpose}.${end}`)).toBe(true);
    expect(isFeature("finder.go.none")).toBe(true);
  });

  it("knows only real names", () => {
    expect(isFeature("move.line")).toBe(true);
    expect(isFeature("move.sideways")).toBe(false);
    expect(isFeature(42)).toBe(false);
  });

  it("has the finder's purposes the app opens it for", () => {
    const ui = readFileSync(join(SRC, "renderer/src/lib/ui.svelte.ts"), "utf8");
    const opened = [...ui.matchAll(/purpose: ((?:"[a-z]+"(?: \| )?)+)/g)].flatMap((m) =>
      [...(m[1] ?? "").matchAll(/"([a-z]+)"/g)].map((p) => p[1]),
    );
    expect(opened.sort()).toEqual(Object.keys(FINDER_PURPOSES).sort());
  });
});
