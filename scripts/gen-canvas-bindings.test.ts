import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { emitCHeader, emitFfiRust } from "./bindings-emit-ffi.ts";
import { emitSwiftFFI } from "./bindings-emit-swift.ts";
import { emitWasmRust, emitWebDts } from "./bindings-emit-wasm.ts";
import { type BindingsManifest, loadBindingsManifest } from "./bindings-spec.ts";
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

  void it("drives all 5 emitters (C header, FFI Rust, WASM Rust, Web .d.ts, Swift FFI) dynamically from the manifest", () => {
    const synthetic: BindingsManifest = {
      statics: [
        {
          name: "probe_safe_token",
          js: "probeSafeToken",
          args: [{ name: "token", ty: "str" }],
          ret: "bool",
          body: "canvas_client::probe_safe_token(token)",
          ffi: true,
          wasm: true,
          swift: true,
        },
      ],
      methods: [
        {
          name: "probe_ping",
          shared: {
            js: "probePing",
            mut: false,
            args: [{ name: "code", ty: "u32" }],
            ret: "bool",
            body: "c.probe_ping(code)",
          },
        },
      ],
    };

    assert.match(emitCHeader(synthetic), /bool canvas_probe_safe_token\(const char \*token\);/);
    assert.match(emitCHeader(synthetic), /bool canvas_probe_ping\(CanvasHandle \*handle, uint32_t code\);/);
    assert.match(emitFfiRust(synthetic), /unsafe_static canvas_probe_safe_token\(str token\) -> bool/);
    assert.match(emitFfiRust(synthetic), /method canvas_probe_ping\(u32 code\) -> bool/);
    assert.match(emitWasmRust(synthetic), /js_name = probeSafeToken/);
    assert.match(emitWasmRust(synthetic), /js_name = probePing/);
    assert.match(emitWebDts(synthetic), /export function probeSafeToken\(token: string\): boolean;/);
    assert.match(emitWebDts(synthetic), /probePing\(code: number\): boolean;/);
    const swift = emitSwiftFFI(synthetic);
    assert.match(swift, /static func probeSafeToken\(_ token: String\) -> Bool/);
    assert.match(swift, /guard !token\.utf8\.contains\(0\) else \{ return false \}/);
    assert.match(swift, /canvas_probe_safe_token\(tokenPtr\)/);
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
