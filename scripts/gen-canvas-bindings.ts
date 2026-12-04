import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { emitSwiftDtos, emitTsDtos, loadDtoManifest } from "./bindings-emit-dtos.ts";
import { emitCHeader, emitFfiRust } from "./bindings-emit-ffi.ts";
import { emitSwiftFFI } from "./bindings-emit-swift.ts";
import { emitWasmRust, emitWebDts } from "./bindings-emit-wasm.ts";
import { loadBindingsManifest } from "./bindings-spec.ts";

export interface GeneratedTarget {
  readonly relPath: string;
  readonly content: string;
}

export function generateAllBindings(repoRoot: string): readonly GeneratedTarget[] {
  const manifest = loadBindingsManifest(repoRoot);
  const dtos = loadDtoManifest(repoRoot);
  const coreDtos = dtos.groups.core;
  const inspectDtos = dtos.groups.inspect;
  if (!coreDtos || !inspectDtos) {
    throw new Error("crates/canvas-client/dtos.json must define core and inspect groups");
  }
  return [
    { relPath: "crates/canvas-ffi/include/canvas_ffi.h", content: emitCHeader(manifest) },
    { relPath: "crates/canvas-ffi/src/c_abi/generated.rs", content: emitFfiRust(manifest) },
    { relPath: "crates/canvas-wasm/src/generated.rs", content: emitWasmRust(manifest) },
    { relPath: "apps/canvas-web/src/env.d.ts", content: emitWebDts(manifest) },
    { relPath: "apps/canvas-ipad/Sources/GeneratedCanvasFFI.swift", content: emitSwiftFFI(manifest) },
    { relPath: "apps/canvas-web/src/lib/wasm/generated-dtos.ts", content: emitTsDtos(coreDtos) },
    { relPath: "apps/canvas-web/src/lib/wasm/generated-inspect-dtos.ts", content: emitTsDtos(inspectDtos) },
    { relPath: "apps/canvas-ipad/Sources/GeneratedCanvasDTOs.swift", content: emitSwiftDtos(coreDtos) },
    { relPath: "apps/canvas-ipad/Sources/GeneratedInspectDTOs.swift", content: emitSwiftDtos(inspectDtos) },
  ];
}

export function checkOrWriteBindings(repoRoot: string, checkOnly: boolean): string[] {
  const targets = generateAllBindings(repoRoot);
  const drifted: string[] = [];
  for (const target of targets) {
    const abs = resolve(repoRoot, target.relPath);
    const current = existsSync(abs) ? readFileSync(abs, "utf8") : null;
    if (current === target.content) continue;
    drifted.push(target.relPath);
    if (!checkOnly) {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, target.content, "utf8");
    }
  }
  return drifted;
}

if (process.argv[1] === import.meta.filename) {
  const repoRoot = resolve(import.meta.dirname, "..");
  const checkOnly = process.argv.includes("--check");
  const drifted = checkOrWriteBindings(repoRoot, checkOnly);
  if (checkOnly && drifted.length > 0) {
    console.error(
      `Canvas bindings out of date (${drifted.length}):\n  ${drifted.join("\n  ")}\nRun: node scripts/gen-canvas-bindings.ts`,
    );
    process.exit(1);
  }
  console.log(checkOnly ? "Canvas bindings up to date." : `Generated ${drifted.length} updated binding file(s).`);
}
