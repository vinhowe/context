import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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
      structs: [
        {
          name: "ProbeView",
          doc: "Synthetic ABI struct.",
          fields: [
            { name: "zoom", ty: "f64", default: "1.0" },
            { name: "data_ptr", ty: "const_f32_ptr" },
            { name: "data_len", ty: "usize" },
          ],
        },
      ],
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
        {
          name: "probe_update",
          ffi: {
            args: [
              { name: "node_id", ty: "str" },
              { name: "payload", ty: "bytes" },
            ],
            ret: "json",
            fallback: "{}",
            body: "c.probe_update(node_id, payload)",
          },
        },
        {
          name: "probe_export",
          ffi: {
            args: [{ name: "coords", ty: "f64_slice" }],
            ret: "opt_bytes",
            body: "c.probe_export(coords)",
          },
        },
      ],
    };

    assert.match(
      emitCHeader(synthetic),
      /typedef struct ProbeView \{\n {2}double zoom;\n {2}const float \*data_ptr;\n {2}size_t data_len;\n\} ProbeView;/,
    );
    assert.match(emitCHeader(synthetic), /bool canvas_probe_safe_token\(const char \*token\);/);
    assert.match(emitCHeader(synthetic), /bool canvas_probe_ping\(CanvasHandle \*handle, uint32_t code\);/);
    assert.match(emitFfiRust(synthetic), /#\[repr\(C\)\]\n#\[derive\(Debug, Clone, Copy\)\]\npub struct ProbeView \{/);
    assert.match(emitFfiRust(synthetic), /zoom: 1\.0,/);
    assert.match(emitFfiRust(synthetic), /data_ptr: ptr::null\(\),/);
    assert.match(emitFfiRust(synthetic), /unsafe_static canvas_probe_safe_token\(str token\) -> bool/);
    assert.match(emitFfiRust(synthetic), /method canvas_probe_ping\(u32 code\) -> bool/);
    assert.match(emitWasmRust(synthetic), /js_name = probeSafeToken/);
    assert.match(emitWasmRust(synthetic), /js_name = probePing/);
    assert.match(emitWebDts(synthetic), /export function probeSafeToken\(token: string\): boolean;/);
    assert.match(emitWebDts(synthetic), /probePing\(code: number\): boolean;/);
    const swift = emitSwiftFFI(synthetic);
    assert.match(swift, /guard !s\.utf8\.contains\(0\) else \{ return fb\(\) \}/);
    assert.match(
      swift,
      /static func probeSafeToken\(_ token: String\) -> Bool \{ withC\(token, false\) \{ p0 in canvas_probe_safe_token\(p0\) \} \}/,
    );
    assert.match(swift, /struct CanvasHandleFFI/);
    assert.match(swift, /func probePing\(_ code: UInt32\) -> Bool \{ canvas_probe_ping\(raw, code\) \}/);
    assert.match(
      swift,
      /func probeUpdate\(nodeId: String, payload: Data\) -> String \{ CanvasClientFFI\.withC\(nodeId, "\{\}"\)/,
    );
    assert.match(swift, /CanvasClientFFI\.withBytes\(payload, "\{\}"\)/);
    assert.match(swift, /CanvasClientFFI\.takeString\(canvas_probe_update\(raw, p0, p1, n1\)\) \?\? "\{\}"/);
    assert.match(
      swift,
      /func probeExport\(_ coords: \[Double\]\) -> Data\? \{ var outLen = 0; return CanvasClientFFI\.withDoubles\(coords, nil\)/,
    );
    assert.match(swift, /CanvasClientFFI\.takeBytes\(canvas_probe_export\(raw, p0, n0, &outLen\), len: outLen\)/);
  });

  void it("keeps all iPad Swift sources and tests off raw C-ABI canvas_* calls outside GeneratedCanvasFFI.swift", () => {
    const rawCallRe = /\b(?:canvas_[a-z0-9_]+\s*\(|withOptionalCString\b)/;
    const violations: string[] = [];
    const scanDir = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) scanDir(full);
        else if (entry.name.endsWith(".swift") && entry.name !== "GeneratedCanvasFFI.swift") {
          const src = readFileSync(full, "utf8");
          if (rawCallRe.test(src)) violations.push(entry.name);
        }
      }
    };
    scanDir(resolve(REPO_ROOT, "apps/canvas-ipad/Sources"));
    scanDir(resolve(REPO_ROOT, "apps/canvas-ipad/Tests"));
    assert.deepEqual(
      violations,
      [],
      `Raw C-ABI calls found outside GeneratedCanvasFFI.swift: ${violations.join(", ")}`,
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
    assert.ok(cSymbols.length >= 25, `Expected >= 25 C ABI symbols, got ${cSymbols.length}`);
    for (const sym of cSymbols) {
      assert.ok(ffiSource.includes(sym), `C header symbol ${sym} missing from canvas-ffi Rust sources`);
    }
  });
});
