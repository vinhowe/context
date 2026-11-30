import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "svelte/compiler";

const COMPONENTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "components");

function compileSvelte(fileName: string, generate: "client" | "server") {
  const filename = join(COMPONENTS_DIR, fileName);
  const source = readFileSync(filename, "utf8");
  const result = compile(source, { filename, generate, dev: false });
  return { source, js: result.js.code };
}

void describe("Canvas tight-viewport chrome invariants (i-92bb7a)", () => {
  void it("keeps CanvasToolbar strictly single-row without wrapping onto an orphan second row", () => {
    const { source } = compileSvelte("CanvasToolbar.svelte", "client");
    assert.match(source, /data-canvas-toolbar[^>]*flex-nowrap/);
    assert.equal(source.includes("flex-wrap"), false, "CanvasToolbar must never flex-wrap");
  });

  void it("keeps SelectionBar single-row with horizontal scroll instead of multi-row vertical wrapping", () => {
    const { source } = compileSvelte("SelectionBar.svelte", "client");
    assert.match(source, /<FloatingBar[^>]*flex-nowrap[^>]*overflow-x-auto/);
    assert.equal(source.includes("flex-wrap"), false, "SelectionBar must not flex-wrap");
  });

  void it("bounds CanvasContextMenu and modal dialogs within tight viewport heights", () => {
    const menu = compileSvelte("CanvasContextMenu.svelte", "client").source;
    assert.match(menu, /max-h-\[calc\(100dvh-16px\)\]/);
    assert.match(menu, /overflow-y-auto/);

    for (const file of ["CommandPalette.svelte", "BoardSwitcher.svelte", "ShareDialog.svelte"]) {
      const src = compileSvelte(file, "client").source;
      assert.match(src, /max-h-full/, `${file} dialog must bound height inside tight viewports`);
    }
  });
});
