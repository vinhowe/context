<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import ContextLogo3D from "#lib/components/ContextLogo3D.svelte";
  import PresenceAvatars from "#lib/components/PresenceAvatars.svelte";
  import ToolbarIconButton from "#lib/components/ToolbarIconButton.svelte";
  import { Button, FloatingBar, Icon } from "@context/ui";
  import type { ToolMode } from "#lib/input";
  import type { SyncStatus } from "#lib/sync";
  import type { PeerCursor } from "#lib/wasm/bridge";

  interface Props {
    isApple: boolean;
    canUndo: boolean;
    canRedo: boolean;
    toolMode: ToolMode;
    openCommentCount: number;
    commentsDrawerOpen: boolean;
    syncStatus: SyncStatus;
    syncPending: number;
    remotePeers: PeerCursor[];
    isGuest: boolean;
    readOnly: boolean;
    mcpAllowed?: boolean | undefined;
    currentBoardTitle: string;
    onOpenBoardSwitcher: () => void;
    onOpenPalette: () => void;
    onOpenShare: () => void;
    onToggleCommentsDrawer: () => void;
    onOpenAgentConnect?: (() => void) | undefined;
    onRunAction: (actionId: string) => void;
  }

  const {
    isApple,
    canUndo,
    canRedo,
    toolMode,
    openCommentCount,
    commentsDrawerOpen,
    syncStatus,
    syncPending,
    remotePeers,
    isGuest,
    readOnly,
    mcpAllowed = false,
    currentBoardTitle,
    onOpenBoardSwitcher,
    onOpenPalette,
    onOpenShare,
    onToggleCommentsDrawer,
    onOpenAgentConnect,
    onRunAction,
  }: Props = $props();

  const copyStore = getCopyStore();
  const syncLabel = $derived(
    copyText(copyStore, "status.sync", { variant: syncStatus, params: { pending: syncPending } }),
  );

  const syncDotClass = $derived(
    syncStatus === "online"
      ? "bg-success"
      : syncStatus === "syncing"
        ? "bg-warning animate-pulse motion-reduce:animate-none"
        : "bg-muted-foreground/40",
  );
</script>

<div data-canvas-toolbar data-pod-plane class="flex min-w-0 flex-nowrap items-center justify-between gap-2">
  <div class="flex min-w-0 shrink items-center gap-2.5">
    <span class="inline-flex shrink-0 items-center justify-center">
      <span class="sr-only"><Copy id="app.title" /></span>
      <ContextLogo3D size={42} />
    </span>

    <FloatingBar class="min-w-0 shrink gap-0.5">
      {#if !isGuest}
        <CanvasTooltip label={currentBoardTitle} side="bottom" align="start">
          <Button
            variant="ghost"
            data-board-switcher-trigger
            aria-label="Switch board: {currentBoardTitle}"
            class="min-w-0 max-md:size-7 max-md:p-0"
            onclick={onOpenBoardSwitcher}
          >
            <Icon name="layers" class="size-3.5 shrink-0" />
            <span class="sr-only"><Copy id="boards.switcher_button" /></span>
            <span class="hidden min-w-0 max-w-20 truncate md:inline lg:max-w-28 xl:max-w-36">{currentBoardTitle}</span>
          </Button>
        </CanvasTooltip>
      {:else if currentBoardTitle}
        <CanvasTooltip label={currentBoardTitle} side="bottom" align="start">
          <span
            data-guest-board-title
            class="ui-trim inline-flex h-7 min-w-0 max-w-28 items-center px-2 text-xs font-medium text-foreground sm:max-w-44 md:max-w-60"
          >
            <span class="min-w-0 truncate">{currentBoardTitle}</span>
          </span>
        </CanvasTooltip>
      {/if}

      <CanvasTooltip label={syncLabel.text} side="bottom" align="start">
        <span
          role="status"
          aria-label={syncLabel.text}
          data-sync-status={syncStatus}
          class="relative inline-flex h-5 shrink-0 items-center justify-center pr-0.5 after:absolute after:-inset-x-1.5 after:-inset-y-1"
        >
          <span class="size-1.5 rounded-full {syncDotClass}"></span>
        </span>
      </CanvasTooltip>

      <ToolbarIconButton
        icon="search"
        size="icon"
        copyId="palette.dialog_label"
        shortcut={isApple ? "⌘K" : "Ctrl+K"}
        side="bottom"
        align="start"
        onclick={onOpenPalette}
      />
    </FloatingBar>
  </div>

  <div class="ml-auto flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2">
    {#if remotePeers.length > 0}
      <FloatingBar class="hidden min-w-0 shrink-0 min-[340px]:inline-flex">
        <PresenceAvatars peers={remotePeers} />
      </FloatingBar>
    {/if}

    <FloatingBar class="min-w-0 shrink-0 gap-0.5">
      {#if !readOnly}
        <ToolbarIconButton
          icon="message-square"
          size="icon"
          copyId="action.tool_comment"
          shortcut="C"
          side="bottom"
          active={toolMode === "comment"}
          data-comment-tool-button
          onclick={() => onRunAction(toolMode === "comment" ? "tool.select" : "tool.comment")}
        />
      {/if}
      <CanvasTooltip copyId="comments.title" side="bottom">
        <Button
          variant="ghost"
          size={openCommentCount > 0 ? "sm" : "icon"}
          data-comments-drawer-toggle
          aria-label={copyText(copyStore, "comments.title").text}
          aria-pressed={commentsDrawerOpen}
          class="gap-1.5 {commentsDrawerOpen ? 'bg-secondary text-foreground' : 'text-foreground'}"
          onclick={onToggleCommentsDrawer}
        >
          {#if readOnly}
            <Icon name="message-square" class="size-3.5" />
          {:else}
            <Icon name="inbox" class="size-3.5" />
          {/if}
          {#if openCommentCount > 0}
            <span class="text-xs font-medium tabular-nums">{openCommentCount}</span>
          {/if}
        </Button>
      </CanvasTooltip>
    </FloatingBar>

    <FloatingBar class="min-w-0 shrink-0 gap-0.5">
      {#if readOnly}
        <span class="ui-trim inline-flex h-7 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground">
          <Icon name="eye" class="size-3.5" />
          <Copy id="toolbar.view_only" />
        </span>
      {:else}
        <ToolbarIconButton
          icon="undo"
          size="icon"
          copyId="toolbar.undo"
          shortcut={isApple ? "⌘Z" : "Ctrl+Z"}
          side="bottom"
          disabled={!canUndo}
          onclick={() => onRunAction("edit.undo")}
        />
        <ToolbarIconButton
          icon="redo"
          size="icon"
          copyId="toolbar.redo"
          shortcut={isApple ? "⇧⌘Z" : "Ctrl+Shift+Z"}
          side="bottom"
          align={isGuest ? "end" : "center"}
          disabled={!canRedo}
          onclick={() => onRunAction("edit.redo")}
        />
      {/if}
    </FloatingBar>

    {#if !readOnly && !isGuest}
      <FloatingBar class="min-w-0 shrink-0 gap-0.5">
        <ToolbarIconButton
          icon="share"
          label="Share board"
          side="bottom"
          align="end"
          class="max-md:size-7 max-md:p-0"
          onclick={onOpenShare}
        >
          <span class="sr-only md:not-sr-only"><Copy id="toolbar.share" /></span>
        </ToolbarIconButton>
      </FloatingBar>
    {:else if isGuest && mcpAllowed && onOpenAgentConnect}
      <FloatingBar class="min-w-0 shrink-0 gap-0.5">
        <ToolbarIconButton
          icon="bot"
          copyId="guest_mcp.button"
          side="bottom"
          align="end"
          class="max-md:size-7 max-md:p-0"
          onclick={onOpenAgentConnect}
        >
          <span class="sr-only md:not-sr-only"><Copy id="guest_mcp.button" /></span>
        </ToolbarIconButton>
      </FloatingBar>
    {/if}
  </div>
</div>
