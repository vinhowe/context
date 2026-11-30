import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "svelte/compiler";
import { CANVAS_Z } from "./canvas-layers.ts";

const COMPONENTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "components");

const VIEWPORT_LAYERS: readonly { file: string; key: keyof typeof CANVAS_Z }[] = [
  { file: "SectionLayer.svelte", key: "sections" },
  { file: "ConnectorLabelLayer.svelte", key: "connectorLabels" },
  { file: "WidgetLayer.svelte", key: "widgets" },
  { file: "CardEditorOverlay.svelte", key: "cardEditor" },
  { file: "CanvasToast.svelte", key: "toast" },
];

const RETIRED_ZERO_DOM_LAYERS = ["CardLayer.svelte", "SelectionLayer.svelte", "PeerCursors.svelte"] as const;

function compileComponent(file: string, generate: "client" | "server") {
  const filename = join(COMPONENTS_DIR, file);
  const source = readFileSync(filename, "utf8");
  const result = compile(source, { filename, generate, dev: false });
  return { source, js: result.js.code };
}

void describe("CANVAS_Z layer hierarchy", () => {
  void it("stacks peer presence above resting cards and active editors, below chrome, modals, and toasts", () => {
    const z: Record<keyof typeof CANVAS_Z, number> = CANVAS_Z;
    assert.ok(z.sections <= z.connectorLabels);
    assert.ok(z.sections <= z.cards);
    assert.ok(z.cards < z.widgets);
    assert.ok(z.widgets < z.selection);
    assert.ok(z.selection < z.cardEditor);
    assert.ok(z.cardEditor < z.peerCursors);
    assert.ok(z.peerCursors < z.chrome);
    assert.ok(z.chrome < z.contextMenu);
    assert.ok(z.contextMenu < z.modal);
    assert.ok(z.modal < z.toast);
  });

  void it("wires every active-DOM viewport layer component to CANVAS_Z instead of ad-hoc z-* utilities", () => {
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

void describe("M2b-1 resting overlay retirement & Focus-Swap alignment", () => {
  void it("retires CardLayer, SelectionLayer, and PeerCursors to zero visual DOM nodes", () => {
    const retiredSelectors = [
      "data-card-id",
      "data-card-run",
      "data-selection-box",
      "data-selection-handle",
      "data-selection-rotate",
      "data-selection-marquee",
      "data-selection-lasso",
      "data-connector-handle",
      "data-connector-snap-point",
      "data-snap-guide",
      "data-peer-cursors",
    ];
    for (const file of RETIRED_ZERO_DOM_LAYERS) {
      const server = compileComponent(file, "server");
      const client = compileComponent(file, "client");
      assert.equal(server.js.includes("<"), false, `${file} SSR output must contain zero DOM elements`);
      assert.equal(client.js.includes("<"), false, `${file} client output must contain zero DOM elements`);
      for (const selector of retiredSelectors) {
        assert.equal(server.source.includes(selector), false, `${file} must not contain ${selector}`);
      }
    }
  });

  void it("gates SectionLayer and ConnectorLabelLayer strictly on active inline editing", () => {
    const sec = compileComponent("SectionLayer.svelte", "server");
    const secClient = compileComponent("SectionLayer.svelte", "client");
    assert.match(sec.source, /\{#if editingSection\}/);
    assert.match(sec.source, /\{#key editingSection\.node_id\}/);
    assert.match(sec.source, /data-section-title-input/);
    assert.equal(sec.source.includes("oklchToCss"), false);
    assert.equal(sec.source.includes("truncate"), false);
    assert.equal(sec.source.includes("$effect"), false);
    assert.doesNotMatch(sec.source, /onblur=\{[^}]*editingSection\.node_id/);
    assert.match(sec.source, /onblur=\{handleBlur\}/);
    assert.match(secClient.js, /\$\.event\(['"]blur['"],\s*input,\s*handleBlur\)/);
    assert.match(
      secClient.js,
      /function handleBlur[\s\S]*?const current = \$\.get\(editingSection\);\s*if \(!current\) return;/,
    );

    const conn = compileComponent("ConnectorLabelLayer.svelte", "server");
    const connClient = compileComponent("ConnectorLabelLayer.svelte", "client");
    assert.match(conn.source, /\{#if editingConnector\}/);
    assert.match(conn.source, /\{#key editingConnector\.node_id\}/);
    assert.match(conn.source, /data-connector-label-input/);
    assert.equal(conn.source.includes("truncate"), false);
    assert.equal(conn.source.includes("$effect"), false);
    assert.doesNotMatch(conn.source, /onblur=\{[^}]*editingConnector\.node_id/);
    assert.match(conn.source, /onblur=\{handleBlur\}/);
    assert.match(connClient.js, /\$\.event\(['"]blur['"],\s*input,\s*handleBlur\)/);
    assert.match(
      connClient.js,
      /function handleBlur[\s\S]*?const current = \$\.get\(editingConnector\);\s*if \(!current\) return;/,
    );
  });

  void it("removes 1px border box-sizing inset and ring collision from CardEditorOverlay", () => {
    const { source } = compileComponent("CardEditorOverlay.svelte", "client");
    assert.equal(source.includes("border border-foreground/"), false);
    assert.equal(source.includes("-left-px"), false);
    assert.match(source, /ring-1 ring-inset ring-foreground\/30 bg-transparent/);
    assert.match(source, /outline-1 -outline-offset-1 outline-foreground\/35 bg-surface shadow-lg ring-2/);
    assert.match(source, /data-vim-mode=\{vimSubMode\}[\s\S]*\bleft-0\b/);
  });

  void it("keeps WidgetLayer, CanvasChrome a11y tree, and CanvasViewportLayers active mounts intact", () => {
    const layers = readFileSync(join(COMPONENTS_DIR, "CanvasViewportLayers.svelte"), "utf8");
    assert.match(layers, /<CardLayer\s*\/>/);
    assert.match(layers, /<SelectionLayer\s*\/>/);
    assert.match(layers, /<PeerCursors\s*\/>/);
    assert.match(layers, /<WidgetLayer\b/);
    assert.equal(layers.includes("visibleCards"), false);
    assert.equal(layers.includes("selectionOverlay"), false);
    assert.equal(layers.includes("remotePeers"), false);

    const widgetLayer = readFileSync(join(COMPONENTS_DIR, "WidgetLayer.svelte"), "utf8");
    assert.match(widgetLayer, /data-widget-id=\{widget\.node_id\}/);

    const chrome = readFileSync(join(COMPONENTS_DIR, "CanvasChrome.svelte"), "utf8");
    assert.match(chrome, /class="sr-only"\s+role="application"/);
  });
});
