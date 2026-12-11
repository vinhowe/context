import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { compile } from "svelte/compiler";
import { editorBoxStyle, editorMountKey, editorPresentationKey } from "./card-editor-geometry.ts";
import type { EditSessionView } from "./wasm/types.ts";

function makeSession(overrides: Partial<EditSessionView> = {}): EditSessionView {
  return {
    node_id: "card-1",
    screen_x: 100,
    screen_y: 120,
    screen_width: 240,
    screen_height: 140,
    rotation_rad: 0,
    use_upright_lens: false,
    zoom: 1,
    text: "Hello world",
    caret_utf16: 5,
    style: {
      chrome: "card",
      sizing: "auto_height",
      align: "left",
      font: "sans",
      base_font_size: 16,
    },
    ...overrides,
  };
}

void describe("CardEditorOverlay live pose tracking", () => {
  void it("keeps editorMountKey invariant across pose, style, font-size, and zoom so CodeMirror never remounts", () => {
    const base = makeSession();
    const dragged = makeSession({ screen_x: 420.5, screen_y: 310.25 });
    const resized = makeSession({ screen_width: 380, screen_height: 220 });
    const rotated = makeSession({ rotation_rad: 0.45, use_upright_lens: true });
    const caretMoved = makeSession({ caret_utf16: 11, text: "Hello world!" });
    const fontSized = makeSession({ style: { ...base.style, base_font_size: 32 } });
    const fontChanged = makeSession({ style: { ...base.style, font: "serif" } });
    const zoomed = makeSession({ zoom: 1.5 });

    const baseKey = editorMountKey(base);
    assert.equal(editorMountKey(dragged), baseKey);
    assert.equal(editorMountKey(resized), baseKey);
    assert.equal(editorMountKey(rotated), baseKey);
    assert.equal(editorMountKey(caretMoved), baseKey);
    assert.equal(editorMountKey(fontSized), baseKey);
    assert.equal(editorMountKey(fontChanged), baseKey);
    assert.equal(editorMountKey(zoomed), baseKey);

    // Only switching to a different node identity remounts the editor.
    assert.notEqual(editorMountKey(makeSession({ node_id: "card-2" })), baseKey);

    // Typography and zoom changes instead bump editorPresentationKey for in-place compartment reconfiguration.
    const basePres = editorPresentationKey(base);
    assert.equal(editorPresentationKey(dragged), basePres);
    assert.notEqual(editorPresentationKey(fontSized), basePres);
    assert.notEqual(editorPresentationKey(fontChanged), basePres);
    assert.notEqual(editorPresentationKey(zoomed), basePres);
  });

  void it("projects GPU-composited translate3d transforms for normal and upright-lens poses", () => {
    const styleA = editorBoxStyle(makeSession({ screen_x: 100, screen_y: 120 }));
    const styleB = editorBoxStyle(makeSession({ screen_x: 345.5, screen_y: 280.75 }));
    assert.ok(styleA.includes("transform:translate3d(100px,120px,0);"));
    assert.ok(styleB.includes("transform:translate3d(345.5px,280.75px,0);"));
    assert.equal(styleB.includes("left:"), false);
    assert.equal(styleB.includes("top:"), false);

    const lens = editorBoxStyle(
      makeSession({
        screen_x: 200,
        screen_y: 100,
        screen_width: 240,
        screen_height: 140,
        rotation_rad: 0.4,
        use_upright_lens: true,
      }),
    );
    assert.ok(lens.includes("transform:translate3d(320px,170px,0) translate(-50%,-50%);"));
  });

  void it("clamps --card-pad-x on narrow fixed shapes to match Rust at-rest layout 1:1", () => {
    const narrowEllipse = editorBoxStyle(
      makeSession({
        screen_width: 96,
        screen_height: 96,
        zoom: 1,
        style: { chrome: "card", sizing: "fixed", align: "center", font: "sans", base_font_size: 16, shape: "ellipse" },
      }),
    );
    const wideEllipse = editorBoxStyle(
      makeSession({
        screen_width: 200,
        screen_height: 120,
        zoom: 1,
        style: { chrome: "card", sizing: "fixed", align: "center", font: "sans", base_font_size: 16, shape: "ellipse" },
      }),
    );
    assert.ok(narrowEllipse.includes("--card-pad-x:21.12px;"), `expected 22% clamped padX, got: ${narrowEllipse}`);
    assert.ok(wideEllipse.includes("--card-pad-x:28px;"), `expected full 28px ellipse padX, got: ${wideEllipse}`);
  });

  void it("wires CardEditorOverlay.svelte to editorMountKey and editorBoxStyle with absolute top-0 left-0", () => {
    const filename = resolve(import.meta.dirname, "components", "CardEditorOverlay.svelte");
    const source = readFileSync(filename, "utf8");
    const compiled = compile(source, { filename, generate: "client", dev: false }).js.code;

    assert.ok(source.includes("editorMountKey(session)"));
    assert.ok(source.includes("editorPresentationKey(session)"));
    assert.ok(source.includes("reconfigureLivePreviewPresentation("));
    assert.ok(source.includes("if (remounting || isFocusWithinEditorScope(hostEl, e.relatedTarget)) return;"));
    assert.ok(source.includes("editorBoxStyle(session)"));
    assert.ok(source.includes("absolute top-0 left-0"));
    assert.ok(compiled.includes("editorMountKey("));
    assert.ok(compiled.includes("editorPresentationKey("));
    assert.ok(compiled.includes("editorBoxStyle("));

    // Verify scene-motion presence ticks refresh overlay projection including editSession.
    const helpers = readFileSync(resolve(import.meta.dirname, "canvas-helpers.ts"), "utf8");
    const projection = readFileSync(resolve(import.meta.dirname, "canvas-projection.ts"), "utf8");
    assert.match(helpers, /if \(\(step & 2\) !== 0[^)]*\) session\.refreshOverlayProjection\(\);/);
    assert.ok(projection.includes("editSession: bridge.readActiveEditSession()"));
  });
});
