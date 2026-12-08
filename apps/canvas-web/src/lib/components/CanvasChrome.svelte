<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Button, FloatingBar, FloatingSurface } from "@context/ui";
  import type { CanvasSessionController } from "#lib/canvas-session.svelte";
  import AgentTurnBanner from "#lib/components/AgentTurnBanner.svelte";
  import BoardStatusBanners from "#lib/components/BoardStatusBanners.svelte";
  import BoardSwitcher from "#lib/components/BoardSwitcher.svelte";
  import CanvasContextMenu from "#lib/components/CanvasContextMenu.svelte";
  import CanvasToast from "#lib/components/CanvasToast.svelte";
  import CanvasToolButtons from "#lib/components/CanvasToolButtons.svelte";
  import CanvasToolbar from "#lib/components/CanvasToolbar.svelte";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import CommandPalette from "#lib/components/CommandPalette.svelte";
  import GuestAgentDialog from "#lib/components/GuestAgentDialog.svelte";
  import PdfRangeDialog from "#lib/components/PdfRangeDialog.svelte";
  import PerfHud from "#lib/components/PerfHud.svelte";
  import { boardIdForStressPreset, getStressPresetForBoardId, type StressPresetId } from "#lib/dev-stress-board";
  import SelectionBar from "#lib/components/SelectionBar.svelte";
  import ShareDialog from "#lib/components/ShareDialog.svelte";
  import ToolConfigBar from "#lib/components/ToolConfigBar.svelte";
  import VimModeBadge from "#lib/components/VimModeBadge.svelte";
  import {
    cancelPdfRange,
    confirmPdfRange,
    dismissMediaNotice,
    type MediaImportUiState,
    subscribeMediaImportUi,
  } from "#lib/media/media-import-ui";

  const { session }: { session: CanvasSessionController } = $props();
  const copyStore = getCopyStore();
  const zoomResetLabel = $derived(copyText(copyStore, "action.zoom_reset").text);
  const canvasLabel = $derived(copyText(copyStore, "canvas.application_label").text);

  let mediaUi = $state<MediaImportUiState>({ noticeCopyId: null, pdfPrompt: null });
  let bottomChromeHeight = $state(0);
  let alertDialogEl: HTMLDialogElement | undefined = $state();
  let agentConnectOpen = $state(false);
  let isDark = $state(false);
  const fatalError = $derived(session.bootSession.guestError ?? session.meta.gpuError);

  function handleAlertCancel(e: Event): void {
    e.preventDefault();
  }

  // invariant-ignore: no-unreasoned-effect -- subscribes to external window.matchMedia prefers-color-scheme listener
  $effect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    isDark = mq.matches;
    const onChange = (e: MediaQueryListEvent) => (isDark = e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  });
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
    if (session.bootSession.readOnly && mediaUi.pdfPrompt !== null) {
      cancelPdfRange();
    }
  });

  const selectionOverlay = $derived(session.view.selectionOverlay);
  const editingTextStyle = $derived(session.view.editSession?.style ?? null);

  const showToolConfig = $derived(
    !session.bootSession.readOnly &&
      !session.isEditingAny &&
      (session.toolMode === "ink" || session.toolMode === "highlighter" || session.toolMode === "eraser"),
  );

  const showSelectionBar = $derived(
    !session.bootSession.readOnly &&
      (selectionOverlay.selected_ids.length > 0 || (editingTextStyle ?? selectionOverlay.active_text_style) !== null),
  );
</script>

<header
  class="pointer-events-none absolute inset-x-0 top-[max(0.75rem,env(safe-area-inset-top))] z-20 flex flex-col gap-2 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] md:top-[max(1rem,env(safe-area-inset-top))] md:pl-[max(1rem,env(safe-area-inset-left))] md:pr-[max(1rem,env(safe-area-inset-right))] [@media(max-height:520px)]:top-[max(0.5rem,env(safe-area-inset-top))] [@media(max-height:520px)]:gap-1"
>
  {#if !session.uiHidden}
    <CanvasToolbar
      isApple={session.isApple}
      canUndo={session.hud.canUndo}
      canRedo={session.hud.canRedo}
      syncStatus={session.hud.syncStatus}
      syncPending={session.hud.syncPending}
      remotePeers={session.view.remotePeers}
      isGuest={session.bootSession.isGuest}
      readOnly={session.bootSession.readOnly}
      mcpAllowed={session.bootSession.mcpAllowed}
      currentBoardTitle={session.meta.title}
      onOpenBoardSwitcher={session.openSwitcher}
      onOpenPalette={session.openPalette}
      onOpenShare={session.openShare}
      onOpenAgentConnect={() => (agentConnectOpen = true)}
      onRunAction={session.runAction}
    />
    <PerfHud
      active={session.active}
      activeStressPreset={getStressPresetForBoardId(session.bootSession.boardId)}
      onOpenStressPreset={session.bootSession.isGuest
        ? undefined
        : (preset: StressPresetId) => session.selectBoard(boardIdForStressPreset(preset))}
    />
  {/if}
  <BoardStatusBanners
    deletedNotice={session.meta.deletedNotice}
    archiveNotice={session.meta.archiveNotice}
    activeBoardId={session.bootSession.boardId}
    isActiveBoardArchived={Boolean(session.activeBoard?.archived)}
    mediaNoticeCopyId={mediaUi.noticeCopyId}
    onDismissDeleted={session.dismissDeletedNotice}
    onUndoArchive={() => void session.archiveCtrl.undo()}
    onDismissArchive={session.archiveCtrl.dismiss}
    onRestoreActiveBoard={() => void session.archiveCtrl.toggleActiveBoard()}
    onDismissMedia={dismissMediaNotice}
  />
</header>

{#if !session.uiHidden}
  <div
    bind:offsetHeight={bottomChromeHeight}
    class="pointer-events-none absolute inset-x-0 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-20 flex flex-col items-center gap-2 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] md:bottom-[max(1rem,env(safe-area-inset-bottom))] md:pl-[max(1rem,env(safe-area-inset-left))] md:pr-[max(1rem,env(safe-area-inset-right))] [@media(max-height:520px)]:bottom-[max(0.5rem,env(safe-area-inset-bottom))] [@media(max-height:520px)]:gap-1.5"
  >
    {#if showToolConfig}
      <ToolConfigBar
        toolMode={session.toolMode}
        prefs={session.toolPrefs}
        {isDark}
        onSelectPenPreset={session.prefsActions.selectPenPreset}
        onSetPenPresetWidth={session.prefsActions.setPenPresetWidth}
        onSelectHighlighterPreset={session.prefsActions.selectHighlighterPreset}
        onSetHighlighterPresetWidth={session.prefsActions.setHighlighterPresetWidth}
        onRunAction={session.runAction}
        onSelectEraserPreset={session.prefsActions.selectEraserPreset}
        onSetEraserPresetRadius={session.prefsActions.setEraserPresetRadius}
        onSetEraserMode={session.prefsActions.setEraserMode}
        onSelectColor={session.prefsActions.selectColor}
        onAddColorOklch={session.prefsActions.addColorOklch}
      />
    {/if}

    {#if session.activeVimSubMode}
      <VimModeBadge mode={session.activeVimSubMode} />
    {/if}

    {#if showSelectionBar}
      <SelectionBar
        isApple={session.isApple}
        {isDark}
        hasSelection={selectionOverlay.selected_ids.length > 0}
        selectedCount={selectionOverlay.selected_ids.length}
        isEditing={session.isEditingAny}
        canGroup={selectionOverlay.can_group}
        canUngroup={selectionOverlay.can_ungroup}
        activeMediaLock={selectionOverlay.active_media_lock}
        activeAspectLock={selectionOverlay.active_aspect_lock}
        contextActions={selectionOverlay.context_actions}
        textStyle={editingTextStyle ?? selectionOverlay.active_text_style}
        cardStyle={session.isEditingAny ? null : selectionOverlay.active_card_style}
        inkStyle={session.isEditingAny ? null : selectionOverlay.active_ink_style}
        sectionStyle={session.isEditingAny ? null : selectionOverlay.active_section_style}
        connectorStyle={session.isEditingAny ? null : selectionOverlay.active_connector_style}
        mediaStyle={session.isEditingAny ? null : selectionOverlay.active_media_style}
        linkUnfurlStyle={session.isEditingAny ? null : selectionOverlay.active_link_unfurl_style}
        colorPresets={session.toolPrefs.color_presets}
        styleActions={session.styleActions}
        onEditConnectorLabel={session.editConnectorLabelAction}
        onRunAction={session.runAction}
      />
    {/if}

    {#if !session.bootSession.readOnly}
      <CanvasToolButtons
        toolMode={session.toolMode}
        onRunAction={session.runAction}
        onImportMediaFiles={session.importMediaFiles}
      />
    {/if}
  </div>

  <div
    data-pod-plane
    class="pointer-events-none absolute bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] z-20 hidden flex-col items-start gap-2 sm:flex md:bottom-[max(1rem,env(safe-area-inset-bottom))] md:left-[max(1rem,env(safe-area-inset-left))] [@media(max-height:520px)]:bottom-[max(0.5rem,env(safe-area-inset-bottom))]"
  >
    <FloatingBar class="shrink-0">
      <CanvasTooltip copyId="action.zoom_reset" shortcut={session.isApple ? "⌘0" : "Ctrl+0"} side="top" align="start">
        <Button
          variant="ghost"
          aria-label={zoomResetLabel}
          class="min-w-11 tabular-nums text-muted-foreground hover:text-foreground"
          onclick={() => session.runAction("view.zoom_reset")}
        >
          <Copy id="toolbar.zoom_label" params={{ percent: session.hud.zoomPercent }} />
        </Button>
      </CanvasTooltip>
    </FloatingBar>
  </div>
{/if}
<CanvasToast bottomOffsetPx={session.uiHidden ? 0 : bottomChromeHeight} />
{#if !session.bootSession.readOnly && !session.bootSession.isGuest}
  <AgentTurnBanner bottomOffsetPx={session.uiHidden ? 0 : bottomChromeHeight} />
{/if}

{#if !session.bootSession.readOnly}
  <CanvasContextMenu menu={session.contextMenu} onRun={session.runMenuAction} onClose={session.closeContextMenu} />
{/if}

<CommandPalette
  open={session.paletteOpen}
  isGuest={session.bootSession.isGuest}
  boards={session.meta.boards}
  activeBoardId={session.bootSession.boardId}
  search={session.searchPaletteActions}
  onRun={session.runPaletteAction}
  onSelectBoard={session.selectBoard}
  onClose={session.closePalette}
/>

{#if !session.bootSession.isGuest}
  <BoardSwitcher
    open={session.switcherOpen}
    activeBoardId={session.bootSession.boardId}
    boards={session.meta.boards}
    folders={session.meta.folders}
    archiveNotice={session.meta.archiveNotice}
    onSelectBoard={session.selectBoard}
    onToggleArchiveBoard={session.archiveCtrl.toggleBoard}
    onUndoArchive={session.archiveCtrl.undo}
    onDismissArchiveNotice={session.archiveCtrl.dismiss}
    onDeletedActiveBoard={session.handleDeletedActiveBoard}
    onRefreshMetadata={session.refreshMetadata}
    onClose={session.closeSwitcher}
  />
  <ShareDialog open={session.shareOpen} boardId={session.bootSession.boardId} onClose={session.closeShare} />
{:else if session.bootSession.mcpAllowed}
  <GuestAgentDialog open={agentConnectOpen} onClose={() => (agentConnectOpen = false)} />
{/if}

{#if !session.bootSession.readOnly}
  <PdfRangeDialog prompt={mediaUi.pdfPrompt} onConfirm={confirmPdfRange} onCancel={cancelPdfRange} />
{/if}

{#if fatalError}
  <dialog
    bind:this={alertDialogEl}
    role="alertdialog"
    class="fixed inset-0 m-0 hidden h-full max-h-none w-full max-w-none items-center justify-center border-0 bg-transparent px-4 text-inherit open:flex backdrop:bg-background/90 backdrop:backdrop-blur-sm"
    oncancel={handleAlertCancel}
  >
    <FloatingSurface kind="dialog" class="w-full max-w-sm">
      <h1 class="text-sm font-semibold text-foreground">
        <Copy
          id={session.bootSession.guestError
            ? session.bootSession.guestError === "expired"
              ? "guest.expired_title"
              : "guest.revoked_title"
            : "gpu.unsupported_title"}
        />
      </h1>
      <p class="mt-1.5 text-xs text-muted-foreground">
        <Copy
          id={session.bootSession.guestError
            ? session.bootSession.guestError === "expired"
              ? "guest.expired_body"
              : "guest.revoked_body"
            : "gpu.unsupported_body"}
        />
      </p>
    </FloatingSurface>
  </dialog>
{/if}

<div class="sr-only" role="application" aria-label={canvasLabel}>
  {#each session.view.semanticNodes as node (node.id)}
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
