import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { compileModule } from "svelte/compiler";
import ts from "typescript";

const WATCH_SOURCE = readFileSync(new URL("./watch.svelte.ts", import.meta.url), "utf8");

function stripTypes(source: string, fileName: string): string {
  return ts.transpileModule(source, {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
    },
  }).outputText;
}

void describe("watch()", () => {
  void it("memoizes source() via $derived.by so unchanged primitives on replaced objects do not re-fire", () => {
    const jsSource = stripTypes(WATCH_SOURCE, "watch.svelte.ts");
    const { js } = compileModule(jsSource, {
      filename: "watch.svelte.ts",
      generate: "client",
    });

    // Verify Svelte compiled `$derived.by(source)` into a derived signal read by the effect.
    assert.match(js.code, /\$\.derived\(/, "watch() must compile source() through Svelte derived memoization");
    assert.match(js.code, /\$\.get\(/, "watch() effect must read the memoized derived signal");
    assert.match(js.code, /untrack\(/, "watch() must execute fn() inside untrack()");
  });
});
