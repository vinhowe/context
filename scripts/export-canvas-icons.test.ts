import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { generateRustCanvasIcons } from "./export-canvas-icons.ts";

const ROOT = resolve(import.meta.dirname, "..");
const OUT_FILE = join(ROOT, "crates/canvas-engine/src/canvas_icons.rs");

void describe("export-canvas-icons", () => {
  void it("keeps crates/canvas-engine/src/canvas_icons.rs in sync with packages/ui/src/icons", () => {
    const expected = generateRustCanvasIcons();
    assert.equal(existsSync(OUT_FILE), true, "Missing generated crates/canvas-engine/src/canvas_icons.rs");
    assert.equal(
      readFileSync(OUT_FILE, "utf8"),
      expected,
      "Out-of-sync canvas_icons.rs (run node scripts/export-canvas-icons.ts)",
    );
  });
});
