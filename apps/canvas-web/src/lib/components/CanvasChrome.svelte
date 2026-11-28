<script lang="ts">
  import { Copy } from "@context/dev-review";
  import type { CanvasHudState, PrefsActions, SelectionStyleActions } from "#lib/canvas-actions";
  import CanvasContextMenu from "#lib/components/CanvasContextMenu.svelte";
  import CanvasToolbar from "#lib/components/CanvasToolbar.svelte";
  import CommandPalette from "#lib/components/CommandPalette.svelte";
  import SelectionBar from "#lib/components/SelectionBar.svelte";
  import ShareDialog from "#lib/components/ShareDialog.svelte";
  import ToolConfigBar from "#lib/components/ToolConfigBar.svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import type { ResolvedBootSession } from "#lib/guest";
  import type { ToolMode } from "#lib/input";
  import type {
    ActionDescriptor,
    CanvasContextMenuState,
    CardStyle,
    SelectionOverlayView,
    SemanticNode,
    ToolPrefsSnapshot,
  } from "#lib/wasm/bridge";

  interface Props {
    bootSession: ResolvedBootSession;
    toolMode: ToolMode;
    toolPrefs: ToolPrefsSnapshot;
    selectionOverlay: SelectionOverlayView;
    isEditing: boolean;
    editingTextStyle: CardStyle | null;
    contextMenu: CanvasContextMenuState | null;
    isApple: boolean;
    hud: CanvasHudState;
    shareOpen: boolean;
    paletteOpen: boolean;
    semanticNodes: SemanticNode[];
    searchPaletteActions: (query: string) => ActionDescriptor[];
    onTogglePalette: (open: boolean) => void;
    onCloseContextMenu: () => void;
    onToggleShare: (open: boolean) => void;
    onRunAction: (actionId: string) => void;
    prefsActions: PrefsActions;
    styleActions: SelectionStyleActions;
  }

  const p: Props = $props();
</script>

<header class="pointer-events-none fixed inset-x-0 top-4 z-20 flex flex-col gap-2 px-4">
  <CanvasToolbar
    toolMode={p.toolMode}
    isApple={p.isApple}
    canUndo={p.hud.canUndo}
    canRedo={p.hud.canRedo}
    syncStatus={p.hud.syncStatus}
    syncPending={p.hud.syncPending}
    isGuest={p.bootSession.isGuest}
    readOnly={p.bootSession.readOnly}
    onOpenPalette={() => p.onTogglePalette(true)}
    onOpenShare={() => p.onToggleShare(true)}
    onRunAction={p.onRunAction}
  />

  {#if !p.bootSession.readOnly && (p.toolMode === "ink" || p.toolMode === "eraser")}
    <div class="flex justify-end">
      <ToolConfigBar
        toolMode={p.toolMode}
        prefs={p.toolPrefs}
        onSelectPenPreset={p.prefsActions.selectPenPreset}
        onSetPenPresetWidth={p.prefsActions.setPenPresetWidth}
        onSelectEraserPreset={p.prefsActions.selectEraserPreset}
        onSetEraserPresetRadius={p.prefsActions.setEraserPresetRadius}
        onSetEraserMode={p.prefsActions.setEraserMode}
        onSelectColor={p.prefsActions.selectColor}
        onAddColorOklch={p.prefsActions.addColorOklch}
      />
    </div>
  {/if}
</header>

<div class="pointer-events-none fixed bottom-4 left-4 z-20">
  <FloatingBar>
    <Button
      title="Reset zoom to 100%"
      class="w-14 px-0 tabular-nums text-muted-foreground hover:text-foreground"
      onclick={() => p.onRunAction("view.zoom_reset")}
    >
      <Copy id="toolbar.zoom_label" params={{ percent: p.hud.zoomPercent }} />
    </Button>
  </FloatingBar>
</div>

{#if !p.bootSession.readOnly && (p.selectionOverlay.selected_ids.length > 0 || (p.editingTextStyle ?? p.selectionOverlay.active_text_style) !== null)}
  <SelectionBar
    hasSelection={p.selectionOverlay.selected_ids.length > 0}
    isEditing={p.isEditing}
    canGroup={p.selectionOverlay.can_group}
    canUngroup={p.selectionOverlay.can_ungroup}
    textStyle={p.editingTextStyle ?? p.selectionOverlay.active_text_style}
    inkStyle={p.isEditing ? null : p.selectionOverlay.active_ink_style}
    sectionStyle={p.isEditing ? null : p.selectionOverlay.active_section_style}
    connectorStyle={p.isEditing ? null : p.selectionOverlay.active_connector_style}
    colorPresets={p.toolPrefs.color_presets}
    styleActions={p.styleActions}
    onRunAction={p.onRunAction}
  />
{:else if p.hud.nodeCount === 0}
  <div
    class="pointer-events-none fixed inset-x-0 bottom-5 z-10 flex justify-center px-4 text-center text-xs text-muted-foreground"
  >
    <div class="inline-flex h-7 items-center rounded-full border border-border bg-surface/90 px-3">
      <Copy id="empty.board_hint" />
    </div>
  </div>
{/if}

{#if !p.bootSession.readOnly}
  <CanvasContextMenu menu={p.contextMenu} onRun={p.onRunAction} onClose={p.onCloseContextMenu} />
{/if}

<CommandPalette
  open={p.paletteOpen}
  search={p.searchPaletteActions}
  onRun={p.onRunAction}
  onClose={() => p.onTogglePalette(false)}
/>

{#if !p.bootSession.isGuest}
  <ShareDialog open={p.shareOpen} boardId={p.bootSession.boardId} onClose={() => p.onToggleShare(false)} />
{/if}

{#if p.bootSession.guestError}
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-background/90 px-4 backdrop-blur-sm">
    <div
      role="alertdialog"
      aria-modal="true"
      class="w-full max-w-sm rounded-[var(--radius-panel)] border border-border bg-surface p-5 shadow-xl"
    >
      <h1 class="text-sm font-semibold text-foreground">
        <Copy id={p.bootSession.guestError === "expired" ? "guest.expired_title" : "guest.revoked_title"} />
      </h1>
      <p class="mt-1.5 text-xs text-muted-foreground">
        <Copy id={p.bootSession.guestError === "expired" ? "guest.expired_body" : "guest.revoked_body"} />
      </p>
    </div>
  </div>
{/if}

<div class="sr-only" role="application" aria-label="Infinite canvas">
  {#each p.semanticNodes as node (node.id)}
    <article aria-label={node.label}>
      {#if node.heading_level}
        <div role="heading" aria-level={node.heading_level}>{node.label}</div>
      {:else}
        <div>{node.label}</div>
      {/if}
    </article>
  {/each}
</div>
