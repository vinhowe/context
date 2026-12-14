<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Button, FloatingBar, Icon } from "@context/ui";
  import type { CanvasSessionController } from "#lib/canvas-session.svelte";
  import AgentTurnBanner from "#lib/components/AgentTurnBanner.svelte";
  import BoardStatusBanners from "#lib/components/BoardStatusBanners.svelte";
  import BoardSwitcher from "#lib/components/BoardSwitcher.svelte";
  import CanvasContextMenu from "#lib/components/CanvasContextMenu.svelte";
  import CanvasModalDialog from "#lib/components/CanvasModalDialog.svelte";
  import CanvasToast from "#lib/components/CanvasToast.svelte";
  import CanvasToolButtons from "#lib/components/CanvasToolButtons.svelte";
  import CanvasToolbar from "#lib/components/CanvasToolbar.svelte";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import CanvasZoomControls from "#lib/components/CanvasZoomControls.svelte";
  import CommandPalette from "#lib/components/CommandPalette.svelte";
  import CommentsDrawer from "#lib/components/CommentsDrawer.svelte";
  import GuestAgentDialog from "#lib/components/GuestAgentDialog.svelte";
  import PdfRangeDialog from "#lib/components/PdfRangeDialog.svelte";
  import PerfHud from "#lib/components/PerfHud.svelte";
  import { observeDarkTheme } from "#lib/dom-observers";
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
  } from "#lib/media/media-import";

  const { session }: { session: CanvasSessionController } = $props();
  const copyStore = getCopyStore();
  const canvasLabel = $derived(copyText(copyStore, "canvas.application_label").text);
  const backToContentLabel = $derived(copyText(copyStore, "canvas.back_to_content").text);

  let mediaUi = $state<MediaImportUiState>({ noticeCopyId: null, pdfPrompt: null });
  let bottomChromeHeight = $state(0);
  let agentConnectOpen = $state(false);
  let isDark = $state(false);
  const fatalError = $derived(session.bootSession.guestError ?? session.meta.gpuError);

  // invariant-ignore: no-unreasoned-effect -- subscribes to external prefers-color-scheme listener
  $effect(() => observeDarkTheme((dark) => (isDark = dark), { immediate: true }).dispose);
  $effect(() => subscribeMediaImportUi((next) => (mediaUi = next)));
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
      toolMode={session.toolMode}
      openCommentCount={session.commentsCtrl.overlay.open_count}
      commentsDrawerOpen={session.commentsCtrl.drawerOpen}
      syncStatus={session.hud.syncStatus}
      syncPending={session.hud.syncPending}
      remotePeers={session.view.remotePeers}
      isGuest={session.bootSession.isGuest}
      readOnly={session.bootSession.readOnly}
      mcpAllowed={session.bootSession.mcpAllowed}
      currentBoardTitle={session.meta.title}
      onOpenBoardSwitcher={() => (session.switcherOpen = true)}
      onOpenPalette={() => session.togglePalette(true)}
      onOpenShare={() => (session.shareOpen = true)}
      onToggleCommentsDrawer={() => session.commentsCtrl.toggleDrawer()}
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
    onDismissDeleted={() => (session.meta = { ...session.meta, deletedNotice: null })}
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
    {#if session.hud.contentOffscreen && !session.isEditingAny}
      <div data-pod-plane class="pointer-events-auto">
        <FloatingBar class="shrink-0">
          <CanvasTooltip copyId="action.zoom_fit" shortcut={session.isApple ? "⇧1" : "Shift+1"} side="top">
            <Button
              variant="ghost"
              aria-label={backToContentLabel}
              data-back-to-content
              class="gap-1.5 px-3 text-foreground"
              onclick={() => session.runAction("view.zoom_fit")}
            >
              <Icon name="scan" class="size-3.5" />
              <Copy id="canvas.back_to_content" />
            </Button>
          </CanvasTooltip>
        </FloatingBar>
      </div>
    {/if}

    {#if showToolConfig}
      <ToolConfigBar
        toolMode={session.toolMode}
        prefs={session.toolPrefs}
        {isDark}
        prefsActions={session.prefsActions}
        onRunAction={session.runAction}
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
        onEditConnectorLabel={() => session.runAction("connector.edit_label")}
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

  <CanvasZoomControls zoomPercent={session.hud.zoomPercent} isApple={session.isApple} onRunAction={session.runAction} />
{/if}
<CanvasToast bottomOffsetPx={session.uiHidden ? 0 : bottomChromeHeight} />
{#if !session.bootSession.readOnly && !session.bootSession.isGuest}
  <AgentTurnBanner bottomOffsetPx={session.uiHidden ? 0 : bottomChromeHeight} />
{/if}

{#if !session.bootSession.readOnly}
  <CanvasContextMenu
    menu={session.contextMenu}
    onRun={(id: string) => session.runAction(id, "menu")}
    onClose={session.closeContextMenu}
  />
{/if}

<CommandPalette
  open={session.paletteOpen}
  isGuest={session.bootSession.isGuest}
  boards={session.meta.boards}
  activeBoardId={session.bootSession.boardId}
  search={session.searchPaletteActions}
  onRun={(id: string) => session.runAction(id, "palette")}
  onSelectBoard={session.selectBoard}
  onClose={() => session.togglePalette(false)}
/>

<CommentsDrawer
  open={session.commentsCtrl.drawerOpen}
  threads={session.commentsCtrl.threads}
  activeThreadId={session.commentsCtrl.activeThreadId}
  filter={session.commentsCtrl.filter}
  commentsVisible={session.commentsCtrl.overlay.comments_visible}
  readOnly={session.bootSession.readOnly}
  onFilterChange={session.commentsCtrl.setFilter}
  onSelectThread={(id: string) => session.commentsCtrl.openThread(id, true)}
  onSetResolved={session.commentsCtrl.actions.setResolved}
  onToggleVisibility={() => session.runAction("view.toggle_comments")}
  onEnterCommentTool={session.commentsCtrl.enterCommentTool}
  onClose={() => session.commentsCtrl.toggleDrawer(false)}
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
    onClose={() => (session.switcherOpen = false)}
  />
  <ShareDialog
    open={session.shareOpen}
    boardId={session.bootSession.boardId}
    onClose={() => (session.shareOpen = false)}
  />
{:else if session.bootSession.mcpAllowed}
  <GuestAgentDialog open={agentConnectOpen} onClose={() => (agentConnectOpen = false)} />
{/if}

{#if !session.bootSession.readOnly}
  <PdfRangeDialog prompt={mediaUi.pdfPrompt} onConfirm={confirmPdfRange} onCancel={cancelPdfRange} />
{/if}

<CanvasModalDialog open={Boolean(fatalError)} alert>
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
</CanvasModalDialog>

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
    {:else if node.role === "comment"}
      <div data-semantic-node data-semantic-role="comment" role="note" aria-label={node.label}>{node.label}</div>
    {:else}
      <div data-semantic-node data-semantic-role={node.role} aria-label={node.label}>{node.label}</div>
    {/if}
  {/each}
</div>
