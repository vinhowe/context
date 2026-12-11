import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { compile } from "svelte/compiler";

const COMPONENTS_DIR = import.meta.dirname;
const REPO_ROOT = resolve(COMPONENTS_DIR, "../../../../..");

function compileSvelte(fileName: string, generate: "client" | "server") {
  const filename = resolve(COMPONENTS_DIR, fileName);
  const source = readFileSync(filename, "utf8");
  const result = compile(source, { filename, generate, dev: false });
  return { source, js: result.js.code, warnings: result.warnings };
}

void describe("SelectionBar, PdfRangeDialog, CanvasChrome & copy/catalog.toml", () => {
  void it("SelectionBar compiles cleanly, uses Lock/LockOpen (not Unlock), and gates Lock + unlocked actions", () => {
    const { source, js } = compileSvelte("SelectionBar.svelte", "client");
    const server = compileSvelte("SelectionBar.svelte", "server");
    const btn = compileSvelte("ToolbarIconButton.svelte", "server");
    const stepper = compileSvelte("NumericStepper.svelte", "server");

    assert.equal(/\bUnlock\b/.test(source), false, "SelectionBar must not import deprecated Lucide Unlock");
    assert.match(source, /"lock"/);
    assert.match(source, /"lock-open"/);
    assert.match(source, /data-selection-action="toggle_lock"/);
    assert.match(
      source,
      /activeMediaLock !== null \|\| p\.contextActions\.some\(\(a\) => a\.id === "arrange\.toggle_lock"\)/,
    );
    assert.match(source, /p\.contextActions\.some\(\(a\) => a\.id === "edit\.delete_selection"\)/);
    assert.match(source, /!hasUnlockedSelection/);
    assert.match(js, /arrange\.toggle_lock/);
    assert.match(source, /data-selection-action="toggle_aspect_lock"/);
    assert.match(js, /arrange\.toggle_aspect_lock/);
    assert.match(server.js, /'data-selection-action':\s*'toggle_lock'/);
    assert.match(server.js, /'data-selection-action':\s*'toggle_aspect_lock'/);
    assert.match(btn.js, /'aria-pressed'/);
    assert.match(stepper.js, /formatMixedNumber/);
  });

  void it("SelectionBar includes link unfurl Small/Big size options and unlocked-gated align/distribute controls", () => {
    const { source, js } = compileSvelte("SelectionBar.svelte", "client");
    const server = compileSvelte("SelectionBar.svelte", "server");
    assert.match(source, /data-link-unfurl-inspector/);
    assert.match(source, /link_unfurl\.size_small/);
    assert.match(source, /link_unfurl\.size_big/);
    assert.match(js, /setLinkUnfurlSize/);
    assert.match(server.js, /data-link-unfurl-size/);
    assert.match(source, /data-align-controls/);
    assert.match(js, /arrange\.align_left/);
    assert.match(js, /arrange\.distribute_vertical/);
  });

  void it("PdfRangeDialog and CanvasModalDialog compile cleanly with native modal dialog, single input, alert, and cancel/Enter handling", () => {
    const { source, js } = compileSvelte("PdfRangeDialog.svelte", "client");
    const server = compileSvelte("PdfRangeDialog.svelte", "server");
    const modal = compileSvelte("CanvasModalDialog.svelte", "client");
    const segmented = compileSvelte("SegmentedToggle.svelte", "client");

    assert.match(modal.source, /<dialog\b/);
    assert.match(modal.source, /showModal\(\)/);
    assert.match(modal.source, /oncancel=/);
    assert.match(modal.source, /stopPropagation\(\)/);
    assert.doesNotMatch(modal.source, /role="dialog"/);
    assert.doesNotMatch(modal.source, /aria-modal="true"/);
    assert.match(source, /<CanvasModalDialog\b/);
    assert.match(source, /role="alert"/);
    assert.match(source, /type="text"/);
    assert.equal(source.match(/<input\b/g)?.length ?? 0, 1, "PdfRangeDialog must render a single <input>");
    assert.match(js, /parsePdfPageRange/);
    assert.match(js, /Enter/);
    assert.match(server.js, /media\.pdf_range_title/);
    assert.match(server.js, /media\.pdf_range_invalid/);
    assert.match(segmented.js, /onChange/);
  });

  void it("CanvasChrome subscribes to media-import-ui, wires SelectionBar lock props, and mounts PdfRangeDialog", () => {
    const { source, js } = compileSvelte("CanvasChrome.svelte", "client");
    const banners = compileSvelte("BoardStatusBanners.svelte", "client");
    assert.match(source, /subscribeMediaImportUi/);
    assert.match(source, /<BoardStatusBanners\b/);
    assert.match(banners.source, /role="status"/);
    assert.match(source, /activeMediaLock=\{selectionOverlay\.active_media_lock\}/);
    assert.match(source, /activeAspectLock=\{selectionOverlay\.active_aspect_lock\}/);
    assert.match(source, /contextActions=\{selectionOverlay\.context_actions\}/);
    assert.match(source, /<PdfRangeDialog\b/);
    assert.match(js, /subscribeMediaImportUi/);
  });

  void it("CanvasContextMenu preserves dynamic data-context-action rendering and labels", () => {
    const { source } = compileSvelte("CanvasContextMenu.svelte", "client");
    assert.match(source, /data-context-action=\{item\.id\}/);
    assert.match(source, /\{item\.fallback_title\}/);
  });

  void it("contains zero centered dot (·) in edited Svelte components and new media.* copy entries", () => {
    for (const file of [
      "SelectionBar.svelte",
      "ToolbarIconButton.svelte",
      "NumericStepper.svelte",
      "PdfRangeDialog.svelte",
      "CanvasChrome.svelte",
    ]) {
      const text = readFileSync(resolve(COMPONENTS_DIR, file), "utf8");
      assert.equal(text.includes("·"), false, `Unexpected centered dot in ${file}`);
    }
    const catalog = readFileSync(resolve(REPO_ROOT, "copy/catalog.toml"), "utf8");
    const requiredKeys = [
      "media.pdf_range_title",
      "media.pdf_range_body",
      "media.pdf_range_label",
      "media.pdf_range_placeholder",
      "media.pdf_range_confirm",
      "media.pdf_range_cancel",
      "media.pdf_range_invalid",
      "media.import_unsupported",
      "media.import_too_large",
      "media.import_failed",
      "media.import_button",
      "media.import_photos",
      "media.import_files",
    ];
    for (const key of requiredKeys) {
      const idx = catalog.indexOf(`[entries."${key}"]`);
      assert.notEqual(idx, -1, `Missing copy/catalog.toml key: ${key}`);
      const block = catalog.slice(idx, idx + 220);
      assert.match(block, /status = "draft"/, `Key ${key} must have status = "draft"`);
      assert.equal(block.includes("·"), false, `Key ${key} must not contain centered dot`);
    }
  });
});
