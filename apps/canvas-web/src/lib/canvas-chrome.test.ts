import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "svelte/compiler";

const COMPONENTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "components");
const REPO_ROOT = resolve(COMPONENTS_DIR, "../../../../..");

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
    assert.match(menu, /max-h-\[calc\(100%-16px\)\]/);
    assert.match(menu, /overflow-y-auto/);

    const modal = compileSvelte("CanvasModalDialog.svelte", "client").source;
    assert.match(modal, /max-h-full/, "CanvasModalDialog must bound height inside tight viewports");

    for (const file of [
      "CommandPalette.svelte",
      "BoardSwitcher.svelte",
      "ShareDialog.svelte",
      "GuestAgentDialog.svelte",
      "PdfRangeDialog.svelte",
      "CanvasChrome.svelte",
    ]) {
      const src = compileSvelte(file, "client").source;
      assert.match(src, /<CanvasModalDialog\b/, `${file} must render via shared CanvasModalDialog`);
      assert.doesNotMatch(src, /<dialog\b/, `${file} must delegate native <dialog> to CanvasModalDialog`);
    }
  });
});

void describe("Global Vim mode indicator in Canvas chrome (i-da6ee5)", () => {
  void it("removes canvas-anchored data-vim-mode from CardEditorOverlay and mounts VimModeBadge in CanvasChrome", () => {
    const editor = compileSvelte("CardEditorOverlay.svelte", "client").source;
    assert.equal(editor.includes("data-vim-mode"), false, "CardEditorOverlay must not anchor the Vim badge on canvas");
    assert.match(editor, /subscribeVimSubMode/);

    const chrome = compileSvelte("CanvasChrome.svelte", "client").source;
    assert.match(chrome, /<VimModeBadge\b/);

    const badge = compileSvelte("VimModeBadge.svelte", "server");
    assert.match(badge.source, /data-vim-mode=\{mode\}/);
    assert.match(badge.source, /status\.vim_mode/);
    assert.match(badge.source, /\bui-trim\b/);
    assert.equal(
      badge.source.includes("<FloatingBar"),
      false,
      "VimModeBadge must render one slim box, not a nested FloatingBar",
    );
    assert.equal(badge.source.includes('aria-hidden="true"'), false, "VimModeBadge must not prepend a cursor icon");
  });

  void it("keeps status.vim_mode catalog variants strictly draft and covers all 6 Vim sub-modes", () => {
    const catalog = readFileSync(resolve(REPO_ROOT, "copy/catalog.toml"), "utf8");
    const idx = catalog.indexOf('[entries."status.vim_mode"]');
    assert.notEqual(idx, -1, "Missing copy/catalog.toml key: status.vim_mode");
    const block = catalog.slice(idx, idx + 260);
    assert.match(block, /status = "draft"/);
    for (const variant of ["normal", "insert", "replace", "visual", "visual-line", "visual-block"]) {
      assert.match(block, new RegExp(`^${variant}\\s*=`, "m"), `Missing status.vim_mode variant: ${variant}`);
    }
  });
});

void describe("Canvas floating chrome tooltip coverage (i-d304b3)", () => {
  void it("renders CanvasTooltip via shared @context/ui Tooltip in the top layer with unified geometry-derived caret placement", () => {
    const { source: wrapper } = compileSvelte("CanvasTooltip.svelte", "client");
    assert.match(wrapper, /<Tooltip\b/);
    const uiDir = resolve(import.meta.dirname, "../../../../packages/ui/src");
    const source = readFileSync(resolve(uiDir, "Tooltip.svelte"), "utf8");
    assert.match(source, /popover="manual"/);
    assert.match(source, /use:topLayerPopover/);
    assert.match(source, /prefers-reduced-motion/);
    assert.match(source, /computeTooltipPlacement/);
    assert.match(source, /placement\.caretLeft/);
    assert.match(source, /data-side=\{resolvedSide\}/);
    assert.doesNotMatch(source, /position-try-fallbacks/);
    assert.doesNotMatch(source, /use:portal/);
    assert.doesNotMatch(source, /\bz-50\b/);
    const action = readFileSync(resolve(uiDir, "top-layer-popover.ts"), "utf8");
    assert.match(action, /showPopover/);
    assert.match(action, /hidePopover/);
  });

  void it("wires SelectionBar and floating chrome bars to CanvasTooltip without native title attributes", () => {
    const btnSource = compileSvelte("ToolbarIconButton.svelte", "client").source;
    assert.match(btnSource, /<CanvasTooltip\b/, "ToolbarIconButton must render CanvasTooltip");

    const files = [
      "CanvasToolbar.svelte",
      "PresenceAvatars.svelte",
      "ToolConfigBar.svelte",
      "SelectionBar.svelte",
      "SelectionTextControls.svelte",
      "SelectionTextSizeControl.svelte",
      "SelectionCardControls.svelte",
      "CanvasZoomControls.svelte",
      "ToolbarIconButton.svelte",
      "NumericStepper.svelte",
    ];
    for (const file of files) {
      const { source } = compileSvelte(file, "client");
      assert.match(
        source,
        /<(CanvasTooltip|ToolbarIconButton)\b/,
        `${file} must render CanvasTooltip or ToolbarIconButton`,
      );
      assert.doesNotMatch(source, /\btitle=/, `${file} must use CanvasTooltip instead of native title attributes`);
      assert.doesNotMatch(
        source,
        /role="tooltip"/,
        `${file} must delegate tooltip rendering to top-layer CanvasTooltip`,
      );
    }
  });

  void it("renders SelectionTextSizeControl presets and custom pt input in shared TopLayerPopover", () => {
    const { source } = compileSvelte("SelectionTextSizeControl.svelte", "client");
    assert.match(source, /<TopLayerPopover\b/);
    assert.match(source, /data-font-size-presets/);
    assert.match(source, /data-font-size-input/);
    const popover = compileSvelte("TopLayerPopover.svelte", "client").source;
    assert.match(popover, /popover="manual"/);
    assert.match(popover, /use:topLayerPopover/);
    assert.match(popover, /data-editor-companion/);
    const bar = compileSvelte("SelectionBar.svelte", "client").source;
    assert.match(bar, /HTMLInputElement/);
    const editor = compileSvelte("CardEditorOverlay.svelte", "client").source;
    assert.match(editor, /isFocusWithinEditorScope/);
    assert.match(editor, /isActiveFocusInEditorCompanion/);
  });
});

void describe("Canvas Island Pod surface primitives", () => {
  void it("anchors FloatingBar and CanvasToolButtons on the shared surface-pod token system", () => {
    const floatingBar = readFileSync(resolve(REPO_ROOT, "packages/ui/src/FloatingBar.svelte"), "utf8");
    assert.match(floatingBar, /data-surface="pod"/);
    assert.match(floatingBar, /\bsurface-pod\b/);
    assert.match(floatingBar, /\brounded-pod\b/);

    const dock = compileSvelte("CanvasToolButtons.svelte", "client").source;
    assert.match(dock, /\bsurface-pod\b/);
    assert.match(dock, /\bsurface-pod-active\b/);
    assert.match(dock, /\brounded-dock\b/);
  });

  void it("renders ColorSwatch with ceramic studio sheen and CanvasTooltip", () => {
    const swatch = compileSvelte("ColorSwatch.svelte", "client").source;
    assert.match(swatch, /\bsurface-ceramic-swatch\b/);
    assert.match(swatch, /<CanvasTooltip\b/);
    assert.doesNotMatch(swatch, /\btitle=/);
  });

  void it("keeps the 3D Context logo free-floating outside FloatingBar without an attached sync dot", () => {
    const toolbar = compileSvelte("CanvasToolbar.svelte", "client").source;
    const logoIdx = toolbar.indexOf("<ContextLogo3D");
    const firstBarIdx = toolbar.indexOf("<FloatingBar");
    const syncIdx = toolbar.indexOf("data-sync-status");
    assert.notEqual(logoIdx, -1, "CanvasToolbar must render ContextLogo3D");
    assert.notEqual(firstBarIdx, -1, "CanvasToolbar must render FloatingBar pods");
    assert.ok(logoIdx < firstBarIdx, "ContextLogo3D must sit free-floating outside the first FloatingBar");
    assert.ok(syncIdx > firstBarIdx, "Sync status dot must live inside the board pod, never on the logo");
  });
});
