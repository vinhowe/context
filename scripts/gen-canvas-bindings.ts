import { resolve } from "node:path";
import { emitSwiftDtos, emitTsDtos, loadDtoManifest } from "./bindings-emit-dtos.ts";
import { emitCHeader, emitFfiRust } from "./bindings-emit-ffi.ts";
import { emitSwiftFFI } from "./bindings-emit-swift.ts";
import { emitWasmRust, emitWebDts } from "./bindings-emit-wasm.ts";
import { loadBindingsManifest } from "./bindings-spec.ts";
import { type GeneratedFile, runGeneratedCli, syncGeneratedFiles } from "./lib/sync-generated.ts";

export function generateAllBindings(repoRoot: string): readonly GeneratedFile[] {
  const manifest = loadBindingsManifest(repoRoot);
  const dtos = loadDtoManifest(repoRoot);
  const coreDtos = dtos.groups.core;
  const styleDtos = dtos.groups.style;
  const inspectDtos = dtos.groups.inspect;
  if (!coreDtos || !styleDtos || !inspectDtos) {
    throw new Error("crates/canvas-client/dtos.json must define core, style, and inspect groups");
  }
  const allGroups = [coreDtos, styleDtos, inspectDtos];
  return [
    { relPath: "crates/canvas-ffi/include/canvas_ffi.h", content: emitCHeader(manifest) },
    { relPath: "crates/canvas-ffi/src/c_abi/generated.rs", content: emitFfiRust(manifest) },
    { relPath: "crates/canvas-wasm/src/generated.rs", content: emitWasmRust(manifest) },
    { relPath: "apps/canvas-web/src/env.d.ts", content: emitWebDts(manifest) },
    { relPath: "apps/canvas-ipad/Sources/GeneratedCanvasFFI.swift", content: emitSwiftFFI(manifest) },
    { relPath: "apps/canvas-web/src/lib/wasm/generated-style-dtos.ts", content: emitTsDtos(styleDtos) },
    { relPath: "apps/canvas-web/src/lib/wasm/generated-dtos.ts", content: emitTsDtos(coreDtos) },
    { relPath: "apps/canvas-web/src/lib/wasm/generated-inspect-dtos.ts", content: emitTsDtos(inspectDtos) },
    { relPath: "apps/canvas-ipad/Sources/GeneratedStyleDTOs.swift", content: emitSwiftDtos(styleDtos, allGroups) },
    { relPath: "apps/canvas-ipad/Sources/GeneratedCanvasDTOs.swift", content: emitSwiftDtos(coreDtos, allGroups) },
    { relPath: "apps/canvas-ipad/Sources/GeneratedInspectDTOs.swift", content: emitSwiftDtos(inspectDtos, allGroups) },
  ];
}

export function checkOrWriteBindings(repoRoot: string, checkOnly: boolean): string[] {
  return syncGeneratedFiles(repoRoot, generateAllBindings(repoRoot), checkOnly);
}

if (process.argv[1] === import.meta.filename) {
  const root = resolve(import.meta.dirname, "..");
  process.exitCode = runGeneratedCli({
    root,
    files: generateAllBindings(root),
    checkOnly: process.argv.includes("--check"),
    label: "Canvas bindings",
    runCmd: "node scripts/gen-canvas-bindings.ts",
  });
}
