import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { loadBindingsManifest } from "./bindings-spec.ts";
import { checkOrWriteBindings } from "./gen-canvas-bindings.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..");

void describe("gen-canvas-bindings", () => {
  void it("keeps all 5 generated FFI/WASM/C-header/TS/Swift binding files byte-for-byte in sync with bindings.json", () => {
    const drifted = checkOrWriteBindings(REPO_ROOT, true);
    assert.deepEqual(
      drifted,
      [],
      `Bindings out of date; run \`node scripts/gen-canvas-bindings.ts\`: ${drifted.join(", ")}`,
    );
  });

  void it("contains unique manifest names and matches every C header symbol in Rust FFI", () => {
    const manifest = loadBindingsManifest(REPO_ROOT);
    const seen = new Set<string>();
    for (const s of manifest.statics) {
      assert.equal(seen.has(s.name), false, `Duplicate static binding: ${s.name}`);
      seen.add(s.name);
    }
    for (const m of manifest.methods) {
      assert.equal(seen.has(m.name), false, `Duplicate method binding: ${m.name}`);
      seen.add(m.name);
    }

    const header = readFileSync(resolve(REPO_ROOT, "crates/canvas-ffi/include/canvas_ffi.h"), "utf8");
    const modRs = readFileSync(resolve(REPO_ROOT, "crates/canvas-ffi/src/c_abi/mod.rs"), "utf8");
    const genRs = readFileSync(resolve(REPO_ROOT, "crates/canvas-ffi/src/c_abi/generated.rs"), "utf8");
    const ffiSource = `${modRs}\n${genRs}`;
    const cSymbols = [...header.matchAll(/\b(canvas_[a-z0-9_]+)\s*\(/g)].map((m) => m[1] ?? "");
    assert.ok(cSymbols.length >= 110, `Expected >= 110 C ABI symbols, got ${cSymbols.length}`);
    for (const sym of cSymbols) {
      assert.ok(ffiSource.includes(sym), `C header symbol ${sym} missing from canvas-ffi Rust sources`);
    }
  });
});
