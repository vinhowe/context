import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { CANVAS_Z } from "./canvas-layers.ts";

const COMPONENTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "components");

const VIEWPORT_LAYERS: readonly { file: string; key: keyof typeof CANVAS_Z }[] = [
  { file: "SectionLayer.svelte", key: "sections" },
  { file: "ConnectorLabelLayer.svelte", key: "connectorLabels" },
  { file: "CardLayer.svelte", key: "cards" },
  { file: "WidgetLayer.svelte", key: "widgets" },
  { file: "SelectionLayer.svelte", key: "selection" },
  { file: "CardEditorOverlay.svelte", key: "cardEditor" },
  { file: "PeerCursors.svelte", key: "peerCursors" },
];

void describe("CANVAS_Z layer hierarchy", () => {
  void it("stacks peer presence above resting cards and active editors, below chrome and modals", () => {
    assert.ok(CANVAS_Z.sections <= CANVAS_Z.connectorLabels);
    assert.ok(CANVAS_Z.sections <= CANVAS_Z.cards);
    assert.ok(CANVAS_Z.cards < CANVAS_Z.widgets);
    assert.ok(CANVAS_Z.widgets < CANVAS_Z.selection);
    assert.ok(CANVAS_Z.selection < CANVAS_Z.cardEditor);
    assert.ok(CANVAS_Z.cardEditor < CANVAS_Z.peerCursors);
    assert.ok(CANVAS_Z.peerCursors < CANVAS_Z.chrome);
    assert.ok(CANVAS_Z.chrome < CANVAS_Z.contextMenu);
    assert.ok(CANVAS_Z.contextMenu < CANVAS_Z.modal);
  });

  void it("wires every viewport layer component to CANVAS_Z instead of ad-hoc z-* utilities", () => {
    for (const { file, key } of VIEWPORT_LAYERS) {
      const source = readFileSync(join(COMPONENTS_DIR, file), "utf8");
      assert.match(
        source,
        /import\s*\{\s*CANVAS_Z\s*\}\s*from\s*["']#lib\/canvas-layers["']/,
        `${file} imports CANVAS_Z`,
      );
      assert.ok(source.includes(`style:z-index={CANVAS_Z.${key}}`), `${file} binds style:z-index={CANVAS_Z.${key}}`);
      assert.doesNotMatch(
        source,
        /\bfixed\b[^"]*?\bz-(?:\d+|\[\d+\])/,
        `${file} must not hardcode Tailwind z-* on its fixed viewport layer`,
      );
    }
  });

  void it("projects semantic ARIA nodes with proper HTML roles instead of generic <article> wrappers", () => {
    const chrome = readFileSync(join(COMPONENTS_DIR, "CanvasChrome.svelte"), "utf8");
    assert.match(chrome, /class="sr-only"\s+role="application"/);
    assert.doesNotMatch(chrome, /<article\b/, "CanvasChrome must not wrap every canvas primitive in <article>");
    assert.match(chrome, /<section\s+data-semantic-node\s+data-semantic-role="section"/);
    assert.match(chrome, /<figure\s+data-semantic-node\s+data-semantic-role="media"/);
    assert.match(chrome, /<p\s+data-semantic-node\s+data-semantic-role="card"/);
    assert.match(chrome, /<p\s+data-semantic-node\s+data-semantic-role="ink_stroke"/);
  });
});
