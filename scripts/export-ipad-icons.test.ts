import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { ICONS } from "../packages/ui/src/icons/registry.ts";
import { buildIpadIconFiles, toSwiftCaseName } from "./export-ipad-icons.ts";

const ROOT = resolve(import.meta.dirname, "..");
const OUT_DIR = join(ROOT, "apps/canvas-ipad/Sources/Icons");

void describe("export-ipad-icons", () => {
  void it("escapes Swift reserved keywords and converts kebab-case cleanly", () => {
    assert.equal(toSwiftCaseName("repeat"), "`repeat`");
    assert.equal(toSwiftCaseName("align-center-h"), "alignCenterH");
    assert.equal(toSwiftCaseName("x"), "x");
  });

  void it("keeps apps/canvas-ipad/Sources/Icons in sync with packages/ui/src/icons", () => {
    const generated = buildIpadIconFiles();
    assert.equal(generated.size, 5);
    for (const [filename, expected] of generated) {
      const target = join(OUT_DIR, filename);
      assert.equal(existsSync(target), true, `Missing generated icon file: ${filename}`);
      assert.equal(
        readFileSync(target, "utf8"),
        expected,
        `Out-of-sync icon file (run node scripts/export-ipad-icons.ts): ${filename}`,
      );
    }
    const enumSrc = generated.get("ContextIconName.swift") ?? "";
    for (const name of Object.keys(ICONS)) {
      assert.equal(enumSrc.includes(toSwiftCaseName(name)), true, `Missing Swift case for ${name}`);
    }
  });
});
