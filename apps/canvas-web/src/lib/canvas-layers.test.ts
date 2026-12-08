import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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
        /\b(?:fixed|absolute)\b[^"]*?\bz-(?:\d+|\[\d+\])/,
        `${file} must not hardcode Tailwind z-* on its viewport layer`,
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
  void it("removes dead tombstone layers CardLayer, SelectionLayer, and PeerCursors completely", () => {
    for (const file of RETIRED_ZERO_DOM_LAYERS) {
      assert.equal(existsSync(join(COMPONENTS_DIR, file)), false, `${file} tombstone should be deleted`);
    }
  });

  void it("gates SectionLayer and ConnectorLabelLayer strictly on active inline editing", () => {
    const sec = compileComponent("SectionLayer.svelte", "server");
    const secClient = compileComponent("SectionLayer.svelte", "client");
    assert.match(sec.source, /\{#if editingSection\}/);
    assert.match(sec.source, /\{#key editingSection\.node_id\}/);
    assert.match(sec.source, /<InlineTitleInput\b/);
    assert.match(sec.source, /data-section-title-input/);
    assert.equal(sec.source.includes("oklchToCss"), false);
    assert.equal(sec.source.includes("truncate"), false);
    assert.equal(sec.source.includes("$effect"), false);
    assert.doesNotMatch(sec.source, /onCommit=\{[^}]*editingSection\.node_id/);
    assert.match(sec.source, /onCommit=\{handleCommit\}/);
    assert.match(
      secClient.js,
      /function handleCommit[\s\S]*?const current = \$\.get\(editingSection\);\s*if \(!current\) return;/,
    );

    const conn = compileComponent("ConnectorLabelLayer.svelte", "server");
    const connClient = compileComponent("ConnectorLabelLayer.svelte", "client");
    assert.match(conn.source, /\{#if editingConnector\}/);
    assert.match(conn.source, /\{#key editingConnector\.node_id\}/);
    assert.match(conn.source, /<InlineTitleInput\b/);
    assert.match(conn.source, /data-connector-label-input/);
    assert.equal(conn.source.includes("truncate"), false);
    assert.equal(conn.source.includes("$effect"), false);
    assert.doesNotMatch(conn.source, /onCommit=\{[^}]*editingConnector\.node_id/);
    assert.match(conn.source, /onCommit=\{handleCommit\}/);
    assert.match(
      connClient.js,
      /function handleCommit[\s\S]*?const current = \$\.get\(editingConnector\);\s*if \(!current\) return;/,
    );
  });

  void it("removes 1px border box-sizing inset and ring collision from CardEditorOverlay", () => {
    const { source } = compileComponent("CardEditorOverlay.svelte", "client");
    assert.equal(source.includes("border border-foreground/"), false);
    assert.equal(source.includes("-left-px"), false);
    assert.match(source, /ring-1 ring-inset ring-foreground\/30 bg-transparent/);
    assert.match(source, /outline-1 -outline-offset-1 outline-foreground\/35 bg-surface shadow-lg ring-2/);
  });

  void it("keeps WidgetLayer, CanvasChrome a11y tree, and CanvasViewportLayers active mounts intact", () => {
    const layers = readFileSync(join(COMPONENTS_DIR, "CanvasViewportLayers.svelte"), "utf8");
    assert.equal(layers.includes("CardLayer"), false);
    assert.equal(layers.includes("SelectionLayer"), false);
    assert.equal(layers.includes("PeerCursors"), false);
    assert.match(layers, /<WidgetLayer\b/);
    assert.equal(layers.includes("visibleCards"), false);
    assert.equal(layers.includes("selectionOverlay"), false);
    assert.equal(layers.includes("remotePeers"), false);

    const widgetLayer = readFileSync(join(COMPONENTS_DIR, "WidgetLayer.svelte"), "utf8");
    assert.match(widgetLayer, /data-widget-id=\{widget\.node_id\}/);

    const chrome = readFileSync(join(COMPONENTS_DIR, "CanvasChrome.svelte"), "utf8");
    assert.match(chrome, /class="sr-only"\s+role="application"/);
  });

  void it("uses non-scrolling overflow-clip on [data-canvas-root], page shell, and all viewport overlay wrappers", () => {
    const appSource = readFileSync(join(COMPONENTS_DIR, "..", "CanvasApp.svelte"), "utf8");
    assert.match(appSource, /overflow-clip/);
    assert.doesNotMatch(appSource, /overflow-hidden/);

    const pageSource = readFileSync(join(COMPONENTS_DIR, "..", "..", "routes", "+page.svelte"), "utf8");
    assert.match(pageSource, /overflow-clip/);
    assert.doesNotMatch(pageSource, /overflow-hidden/);

    const cssSource = readFileSync(join(COMPONENTS_DIR, "..", "..", "app.css"), "utf8");
    assert.match(cssSource, /overflow:\s*clip;/);
    assert.doesNotMatch(cssSource, /overflow:\s*hidden;/);

    const editorSource = readFileSync(join(COMPONENTS_DIR, "CardEditorOverlay.svelte"), "utf8");
    assert.match(editorSource, /computeKeepRectInViewportPan/);
    assert.match(editorSource, /EditorView\.scrollHandler/);

    for (const file of [
      "SectionLayer.svelte",
      "ConnectorLabelLayer.svelte",
      "WidgetLayer.svelte",
      "WidgetTitleOverlay.svelte",
    ]) {
      const source = readFileSync(join(COMPONENTS_DIR, file), "utf8");
      assert.match(source, /overflow-clip/, `${file} viewport wrapper must use overflow-clip`);
      assert.doesNotMatch(source, /overflow-hidden/, `${file} viewport wrapper must not be a scroll container`);
    }
  });
});
