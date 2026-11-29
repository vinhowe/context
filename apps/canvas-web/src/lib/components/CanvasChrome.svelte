<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { X } from "@lucide/svelte";
  import type { BoardSummary, FolderSummary } from "#lib/boards-api";
  import type { CanvasHudState, PrefsActions, SelectionStyleActions } from "#lib/canvas-actions";
  import BoardSwitcher from "#lib/components/BoardSwitcher.svelte";
  import CanvasContextMenu from "#lib/components/CanvasContextMenu.svelte";
  import CanvasToolButtons from "#lib/components/CanvasToolButtons.svelte";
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
    switcherOpen: boolean;
    currentBoardTitle: string;
    boards: BoardSummary[];
    folders: FolderSummary[];
    boardDeletedNotice: string | null;
    semanticNodes: SemanticNode[];
    searchPaletteActions: (query: string) => ActionDescriptor[];
    onTogglePalette: (open: boolean) => void;
    onToggleSwitcher: (open: boolean) => void;
    onSelectBoard: (boardId: string) => void;
    onDeletedActiveBoard: (boardId: string) => void;
    onRefreshMetadata: () => Promise<void>;
    onDismissDeletedNotice: () => void;
    onCloseContextMenu: () => void;
    onToggleShare: (open: boolean) => void;
    onRunAction: (actionId: string) => void;
    prefsActions: PrefsActions;
    styleActions: SelectionStyleActions;
  }

  const p: Props = $props();

  const showSelectionBar = $derived(
    !p.bootSession.readOnly &&
      (p.selectionOverlay.selected_ids.length > 0 ||
        (p.editingTextStyle ?? p.selectionOverlay.active_text_style) !== null),
  );
</script>

<header
  class="pointer-events-none fixed inset-x-0 top-[max(0.75rem,env(safe-area-inset-top))] z-20 flex flex-col gap-2 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] md:top-[max(1rem,env(safe-area-inset-top))] md:pl-[max(1rem,env(safe-area-inset-left))] md:pr-[max(1rem,env(safe-area-inset-right))]"
>
  <CanvasToolbar
    toolMode={p.toolMode}
    isApple={p.isApple}
    zoomPercent={p.hud.zoomPercent}
    canUndo={p.hud.canUndo}
    canRedo={p.hud.canRedo}
    syncStatus={p.hud.syncStatus}
    syncPending={p.hud.syncPending}
    isGuest={p.bootSession.isGuest}
    readOnly={p.bootSession.readOnly}
    currentBoardTitle={p.currentBoardTitle}
    onOpenBoardSwitcher={() => p.onToggleSwitcher(true)}
    onOpenPalette={() => p.onTogglePalette(true)}
    onOpenShare={() => p.onToggleShare(true)}
    onRunAction={p.onRunAction}
  />

  {#if p.boardDeletedNotice}
    <div class="pointer-events-auto flex justify-center">
      <div
        role="status"
        class="inline-flex items-center gap-2 rounded-panel border border-border bg-surface/95 px-3 py-1.5 text-xs text-foreground shadow-sm backdrop-blur"
      >
        <Copy id="boards.deleted_notice" params={{ title: p.boardDeletedNotice }} />
        <Button
          size="icon"
          variant="ghost"
          class="size-5"
          aria-label="Dismiss notice"
          onclick={p.onDismissDeletedNotice}
        >
          <X class="size-3" />
        </Button>
      </div>
    </div>
  {/if}

  {#if !p.bootSession.readOnly && (p.toolMode === "ink" || p.toolMode === "eraser")}
    <div class="flex justify-center md:justify-end">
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

<div
  class="pointer-events-none fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-[max(1rem,env(safe-area-inset-left))] z-20 hidden md:block"
>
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

<div
  class="pointer-events-none fixed inset-x-0 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-20 flex flex-col items-center gap-2 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] md:bottom-[max(1rem,env(safe-area-inset-bottom))] md:pl-[max(6rem,calc(env(safe-area-inset-left)+5rem))] md:pr-[max(8rem,calc(env(safe-area-inset-right)+7rem))]"
>
  {#if showSelectionBar}
    <SelectionBar
      hasSelection={p.selectionOverlay.selected_ids.length > 0}
      selectedCount={p.selectionOverlay.selected_ids.length}
      isEditing={p.isEditing}
      canGroup={p.selectionOverlay.can_group}
      canUngroup={p.selectionOverlay.can_ungroup}
      textStyle={p.editingTextStyle ?? p.selectionOverlay.active_text_style}
      inkStyle={p.isEditing ? null : p.selectionOverlay.active_ink_style}
      sectionStyle={p.isEditing ? null : p.selectionOverlay.active_section_style}
      connectorStyle={p.isEditing ? null : p.selectionOverlay.active_connector_style}
      colorPresets={p.toolPrefs.color_presets}
      styleActions={p.styleActions}
      onEditConnectorLabel={() => p.onRunAction("connector.edit_label")}
      onRunAction={p.onRunAction}
    />
  {:else if p.hud.nodeCount === 0}
    <div class="hidden max-w-full justify-center text-center text-xs text-muted-foreground md:flex">
      <div class="inline-flex min-h-7 items-center rounded-full border border-border bg-surface/90 px-3 py-1">
        <Copy id="empty.board_hint" />
      </div>
    </div>
  {/if}

  {#if !p.bootSession.readOnly && !p.isEditing}
    <FloatingBar data-mobile-tool-dock class="no-scrollbar max-w-full gap-0.5 overflow-x-auto touch-pan-x md:hidden">
      <CanvasToolButtons toolMode={p.toolMode} compact onRunAction={p.onRunAction} />
    </FloatingBar>
  {/if}
</div>

{#if !p.bootSession.readOnly}
  <CanvasContextMenu menu={p.contextMenu} onRun={p.onRunAction} onClose={p.onCloseContextMenu} />
{/if}

<CommandPalette
  open={p.paletteOpen}
  isGuest={p.bootSession.isGuest}
  boards={p.boards}
  activeBoardId={p.bootSession.boardId}
  search={p.searchPaletteActions}
  onRun={p.onRunAction}
  onSelectBoard={p.onSelectBoard}
  onClose={() => p.onTogglePalette(false)}
/>

{#if !p.bootSession.isGuest}
  <BoardSwitcher
    open={p.switcherOpen}
    activeBoardId={p.bootSession.boardId}
    boards={p.boards}
    folders={p.folders}
    onSelectBoard={p.onSelectBoard}
    onDeletedActiveBoard={p.onDeletedActiveBoard}
    onRefreshMetadata={p.onRefreshMetadata}
    onClose={() => p.onToggleSwitcher(false)}
  />
  <ShareDialog open={p.shareOpen} boardId={p.bootSession.boardId} onClose={() => p.onToggleShare(false)} />
{/if}

{#if p.bootSession.guestError}
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-background/90 px-4 backdrop-blur-sm">
    <div
      role="alertdialog"
      aria-modal="true"
      class="w-full max-w-sm rounded-[calc(var(--radius-control)+var(--inset-panel))] border border-border bg-surface p-3 shadow-xl"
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
    {#if node.role === "widget"}
      <article role="region" aria-roledescription="widget" aria-label={node.label}>
        <div>{node.label}</div>
      </article>
    {:else if node.role === "ink_stroke"}
      <article data-semantic-role="ink_stroke" aria-label={node.label}>
        <div>{node.label}</div>
      </article>
    {:else}
      <article aria-label={node.label}>
        {#if node.heading_level}
          <div role="heading" aria-level={node.heading_level}>{node.label}</div>
        {:else}
          <div>{node.label}</div>
        {/if}
      </article>
    {/if}
  {/each}
</div>
