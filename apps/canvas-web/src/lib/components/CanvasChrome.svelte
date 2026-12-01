<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { X } from "@lucide/svelte";
  import type { BoardSummary, FolderSummary } from "#lib/boards-api";
  import type { CanvasHudState, PrefsActions, SelectionStyleActions } from "#lib/canvas-actions";
  import type { InvocationSource } from "#lib/canvas-toast-state";
  import AgentTurnBanner from "#lib/components/AgentTurnBanner.svelte";
  import BoardSwitcher from "#lib/components/BoardSwitcher.svelte";
  import CanvasContextMenu from "#lib/components/CanvasContextMenu.svelte";
  import CanvasToast from "#lib/components/CanvasToast.svelte";
  import CanvasToolButtons from "#lib/components/CanvasToolButtons.svelte";
  import CanvasToolbar from "#lib/components/CanvasToolbar.svelte";
  import CommandPalette from "#lib/components/CommandPalette.svelte";
  import PdfRangeDialog from "#lib/components/PdfRangeDialog.svelte";
  import SelectionBar from "#lib/components/SelectionBar.svelte";
  import ShareDialog from "#lib/components/ShareDialog.svelte";
  import ToolConfigBar from "#lib/components/ToolConfigBar.svelte";
  import VimModeBadge from "#lib/components/VimModeBadge.svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import type { ResolvedBootSession } from "#lib/guest";
  import type { ToolMode } from "#lib/input";
  import type { VimSubMode } from "#lib/live-preview";
  import {
    cancelPdfRange,
    confirmPdfRange,
    dismissMediaNotice,
    type MediaImportUiState,
    subscribeMediaImportUi,
  } from "#lib/media/media-import-ui";
  import type {
    ActionDescriptor,
    CanvasContextMenuState,
    CardStyle,
    PeerCursor,
    SelectionOverlayView,
    SemanticNode,
    ToolPrefsSnapshot,
  } from "#lib/wasm/bridge";

  interface Props {
    bootSession: ResolvedBootSession;
    gpuError?: string | null;
    toolMode: ToolMode;
    toolPrefs: ToolPrefsSnapshot;
    selectionOverlay: SelectionOverlayView;
    remotePeers: PeerCursor[];
    isEditing: boolean;
    editingTextStyle: CardStyle | null;
    vimSubMode?: VimSubMode | null | undefined;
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
    onRunAction: (actionId: string, source?: InvocationSource) => void;
    prefsActions: PrefsActions;
    styleActions: SelectionStyleActions;
  }

  const p: Props = $props();

  let mediaUi = $state<MediaImportUiState>({ noticeCopyId: null, pdfPrompt: null });
  let bottomChromeHeight = $state(0);
  let alertDialogEl: HTMLDialogElement | undefined = $state();
  const fatalError = $derived(p.bootSession.guestError ?? p.gpuError);

  function handleAlertCancel(e: Event): void {
    e.preventDefault();
  }

  $effect(() => subscribeMediaImportUi((next) => (mediaUi = next)));
  $effect(() => {
    const el = alertDialogEl;
    if (!fatalError || !el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  });
  $effect(() => {
    if (p.bootSession.readOnly && mediaUi.pdfPrompt !== null) {
      cancelPdfRange();
    }
  });

  const showToolConfig = $derived(
    !p.bootSession.readOnly && !p.isEditing && (p.toolMode === "ink" || p.toolMode === "eraser"),
  );

  const showSelectionBar = $derived(
    !p.bootSession.readOnly &&
      (p.selectionOverlay.selected_ids.length > 0 ||
        (p.editingTextStyle ?? p.selectionOverlay.active_text_style) !== null),
  );
</script>

<header
  class="pointer-events-none absolute inset-x-0 top-[max(0.75rem,env(safe-area-inset-top))] z-20 flex flex-col gap-2 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] md:top-[max(1rem,env(safe-area-inset-top))] md:pl-[max(1rem,env(safe-area-inset-left))] md:pr-[max(1rem,env(safe-area-inset-right))] [@media(max-height:520px)]:top-[max(0.5rem,env(safe-area-inset-top))] [@media(max-height:520px)]:gap-1"
>
  <CanvasToolbar
    isApple={p.isApple}
    zoomPercent={p.hud.zoomPercent}
    canUndo={p.hud.canUndo}
    canRedo={p.hud.canRedo}
    syncStatus={p.hud.syncStatus}
    syncPending={p.hud.syncPending}
    remotePeers={p.remotePeers}
    isGuest={p.bootSession.isGuest}
    readOnly={p.bootSession.readOnly}
    currentBoardTitle={p.currentBoardTitle}
    onOpenBoardSwitcher={() => p.onToggleSwitcher(true)}
    onOpenPalette={() => p.onTogglePalette(true)}
    onOpenShare={() => p.onToggleShare(true)}
    onRunAction={p.onRunAction}
  />
  {#if p.boardDeletedNotice}
    <div class="pointer-events-auto flex max-w-full justify-center">
      <div
        role="status"
        class="inline-flex max-w-full min-w-0 items-center gap-2 rounded-panel border border-border bg-surface/95 px-3 py-1.5 text-xs text-foreground shadow-sm backdrop-blur"
      >
        <span class="min-w-0 truncate">
          <Copy id="boards.deleted_notice" params={{ title: p.boardDeletedNotice }} />
        </span>
        <Button
          size="icon"
          variant="ghost"
          class="size-5 shrink-0"
          aria-label="Dismiss notice"
          onclick={p.onDismissDeletedNotice}
        >
          <X class="size-3" />
        </Button>
      </div>
    </div>
  {/if}
  {#if mediaUi.noticeCopyId}
    <div class="pointer-events-auto flex justify-center">
      <div
        role="status"
        data-media-notice={mediaUi.noticeCopyId}
        class="inline-flex items-center gap-2 rounded-panel border border-border bg-surface/95 px-3 py-1.5 text-xs text-foreground shadow-sm backdrop-blur"
      >
        <Copy id={mediaUi.noticeCopyId} />
        <Button size="icon" variant="ghost" class="size-5" aria-label="Dismiss notice" onclick={dismissMediaNotice}>
          <X class="size-3" />
        </Button>
      </div>
    </div>
  {/if}
</header>

<div
  bind:offsetHeight={bottomChromeHeight}
  class="pointer-events-none absolute inset-x-0 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-20 flex flex-col items-center gap-2 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] md:bottom-[max(1rem,env(safe-area-inset-bottom))] md:pl-[max(1rem,env(safe-area-inset-left))] md:pr-[max(1rem,env(safe-area-inset-right))] [@media(max-height:520px)]:bottom-[max(0.5rem,env(safe-area-inset-bottom))] [@media(max-height:520px)]:gap-1.5"
>
  {#if showToolConfig}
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
  {/if}

  {#if p.vimSubMode}
    <VimModeBadge mode={p.vimSubMode} />
  {/if}

  {#if showSelectionBar}
    <SelectionBar
      isApple={p.isApple}
      hasSelection={p.selectionOverlay.selected_ids.length > 0}
      selectedCount={p.selectionOverlay.selected_ids.length}
      isEditing={p.isEditing}
      canGroup={p.selectionOverlay.can_group}
      canUngroup={p.selectionOverlay.can_ungroup}
      activeMediaLock={p.selectionOverlay.active_media_lock}
      activeAspectLock={p.selectionOverlay.active_aspect_lock}
      contextActions={p.selectionOverlay.context_actions}
      textStyle={p.editingTextStyle ?? p.selectionOverlay.active_text_style}
      inkStyle={p.isEditing ? null : p.selectionOverlay.active_ink_style}
      sectionStyle={p.isEditing ? null : p.selectionOverlay.active_section_style}
      connectorStyle={p.isEditing ? null : p.selectionOverlay.active_connector_style}
      colorPresets={p.toolPrefs.color_presets}
      styleActions={p.styleActions}
      onEditConnectorLabel={() => p.onRunAction("connector.edit_label")}
      onRunAction={p.onRunAction}
    />
  {/if}

  {#if !p.bootSession.readOnly}
    <FloatingBar
      data-tool-dock
      class="no-scrollbar max-w-full gap-0.5 overflow-x-auto touch-pan-x sm:overflow-visible md:gap-1"
    >
      <CanvasToolButtons toolMode={p.toolMode} onRunAction={p.onRunAction} />
    </FloatingBar>
  {/if}
</div>

<CanvasToast bottomOffsetPx={bottomChromeHeight} />
{#if !p.bootSession.readOnly && !p.bootSession.isGuest}
  <AgentTurnBanner bottomOffsetPx={bottomChromeHeight} />
{/if}

{#if !p.bootSession.readOnly}
  <CanvasContextMenu
    menu={p.contextMenu}
    onRun={(id: string) => p.onRunAction(id, "menu")}
    onClose={p.onCloseContextMenu}
  />
{/if}

<CommandPalette
  open={p.paletteOpen}
  isGuest={p.bootSession.isGuest}
  boards={p.boards}
  activeBoardId={p.bootSession.boardId}
  search={p.searchPaletteActions}
  onRun={(id: string) => p.onRunAction(id, "palette")}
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

{#if !p.bootSession.readOnly}
  <PdfRangeDialog prompt={mediaUi.pdfPrompt} onConfirm={confirmPdfRange} onCancel={cancelPdfRange} />
{/if}

{#if fatalError}
  <dialog
    bind:this={alertDialogEl}
    role="alertdialog"
    class="fixed inset-0 m-0 hidden h-full max-h-none w-full max-w-none items-center justify-center border-0 bg-transparent px-4 text-inherit open:flex backdrop:bg-background/90 backdrop:backdrop-blur-sm"
    oncancel={handleAlertCancel}
  >
    <div
      class="w-full max-w-sm rounded-[calc(var(--radius-control)+var(--inset-panel))] border border-border bg-surface p-3 shadow-xl"
    >
      <h1 class="text-sm font-semibold text-foreground">
        <Copy
          id={p.bootSession.guestError
            ? p.bootSession.guestError === "expired"
              ? "guest.expired_title"
              : "guest.revoked_title"
            : "gpu.unsupported_title"}
        />
      </h1>
      <p class="mt-1.5 text-xs text-muted-foreground">
        <Copy
          id={p.bootSession.guestError
            ? p.bootSession.guestError === "expired"
              ? "guest.expired_body"
              : "guest.revoked_body"
            : "gpu.unsupported_body"}
        />
      </p>
    </div>
  </dialog>
{/if}

<div class="sr-only" role="application" aria-label="Infinite canvas">
  {#each p.semanticNodes as node (node.id)}
    {#if node.role === "section"}
      <section data-semantic-node data-semantic-role="section" aria-label={node.label}>
        <div role="heading" aria-level={node.heading_level ?? 2}>{node.label}</div>
      </section>
    {:else if node.role === "widget"}
      <div
        data-semantic-node
        data-semantic-role="widget"
        role="region"
        aria-roledescription="widget"
        aria-label={node.label}
      >
        {node.label}
      </div>
    {:else if node.role === "media"}
      <figure data-semantic-node data-semantic-role="media" aria-label={node.label}>
        <figcaption>{node.label}</figcaption>
      </figure>
    {:else if node.role === "ink_stroke"}
      <p data-semantic-node data-semantic-role="ink_stroke" aria-label={node.label}>{node.label}</p>
    {:else if node.heading_level}
      <div data-semantic-node data-semantic-role={node.role} aria-label={node.label}>
        <div role="heading" aria-level={node.heading_level}>{node.label}</div>
      </div>
    {:else if node.role === "card"}
      <p data-semantic-node data-semantic-role="card" aria-label={node.label}>{node.label}</p>
    {:else}
      <div data-semantic-node data-semantic-role={node.role} aria-label={node.label}>{node.label}</div>
    {/if}
  {/each}
</div>
