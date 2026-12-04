import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { emitCHeader, emitFfiRust } from "./bindings-emit-ffi.ts";
import { emitSwiftFFI, emitWasmRust, emitWebDts } from "./bindings-emit-wasm.ts";
import { loadBindingsManifest } from "./bindings-spec.ts";

export interface GeneratedTarget {
  readonly relPath: string;
  readonly content: string;
}

function formatRust(repoRoot: string, raw: string): string {
  const cfg = resolve(repoRoot, "rustfmt.toml");
  const args = existsSync(cfg) ? ["--config-path", cfg] : ["--edition", "2024"];
  return execFileSync("rustfmt", args, {
    cwd: repoRoot,
    input: raw,
    encoding: "utf8",
    maxBuffer: 16 << 20,
    stdio: ["pipe", "pipe", "ignore"],
  });
}

function formatDts(repoRoot: string, raw: string): string {
  return execFileSync(
    resolve(repoRoot, "node_modules/.bin/prettier"),
    ["--stdin-filepath", "apps/canvas-web/src/env.d.ts"],
    { cwd: repoRoot, input: raw, encoding: "utf8", maxBuffer: 16 << 20, stdio: ["pipe", "pipe", "ignore"] },
  );
}

export function generateAllBindings(repoRoot: string): readonly GeneratedTarget[] {
  const manifest = loadBindingsManifest(repoRoot);
  return [
    { relPath: "crates/canvas-ffi/include/canvas_ffi.h", content: emitCHeader(manifest) },
    { relPath: "crates/canvas-ffi/src/c_abi/generated.rs", content: formatRust(repoRoot, emitFfiRust(manifest)) },
    { relPath: "crates/canvas-wasm/src/generated.rs", content: formatRust(repoRoot, emitWasmRust(manifest)) },
    { relPath: "apps/canvas-web/src/env.d.ts", content: formatDts(repoRoot, emitWebDts(manifest)) },
    { relPath: "apps/canvas-ipad/Sources/GeneratedCanvasFFI.swift", content: emitSwiftFFI() },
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
