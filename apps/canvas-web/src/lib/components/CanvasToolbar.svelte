<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import ContextLogo3D from "#lib/components/ContextLogo3D.svelte";
  import PresenceAvatars from "#lib/components/PresenceAvatars.svelte";
  import { Button, FloatingBar, Icon } from "@context/ui";
  import type { SyncStatus } from "#lib/sync";
  import type { PeerCursor } from "#lib/wasm/bridge";

  interface Props {
    isApple: boolean;
    zoomPercent: number;
    canUndo: boolean;
    canRedo: boolean;
    syncStatus: SyncStatus;
    syncPending: number;
    remotePeers: PeerCursor[];
    isGuest: boolean;
    readOnly: boolean;
    currentBoardTitle: string;
    onOpenBoardSwitcher: () => void;
    onOpenPalette: () => void;
    onOpenShare: () => void;
    onRunAction: (actionId: string) => void;
  }

  const {
    isApple,
    zoomPercent,
    canUndo,
    canRedo,
    syncStatus,
    syncPending,
    remotePeers,
    isGuest,
    readOnly,
    currentBoardTitle,
    onOpenBoardSwitcher,
    onOpenPalette,
    onOpenShare,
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

  const onUndo = (): void => onRunAction("edit.undo");
  const onRedo = (): void => onRunAction("edit.redo");
</script>

<div data-canvas-toolbar class="flex min-w-0 flex-nowrap items-center justify-between gap-2">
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

      <CanvasTooltip label="Command Palette" shortcut={isApple ? "⌘K" : "Ctrl+K"} side="bottom" align="start">
        <Button size="icon" variant="ghost" aria-label="Command Palette" onclick={onOpenPalette}>
          <Icon name="search" class="size-3.5" />
        </Button>
      </CanvasTooltip>
    </FloatingBar>
  </div>

  <div class="ml-auto flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2">
    <FloatingBar class="hidden min-w-0 shrink-0 gap-0.5 min-[310px]:inline-flex">
      {#if remotePeers.length > 0}
        <span class="hidden items-center min-[340px]:inline-flex">
          <PresenceAvatars peers={remotePeers} />
        </span>
      {/if}

      <CanvasTooltip label="Reset zoom" shortcut={isApple ? "⌘0" : "Ctrl+0"} side="bottom">
        <Button
          variant="ghost"
          aria-label="Reset zoom to 100%"
          class="h-7 min-w-10 px-1.5 tabular-nums text-muted-foreground hover:text-foreground md:w-14 md:px-0"
          onclick={() => onRunAction("view.zoom_reset")}
        >
          <Copy id="toolbar.zoom_label" params={{ percent: zoomPercent }} />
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
        <CanvasTooltip label="Undo" shortcut={isApple ? "⌘Z" : "Ctrl+Z"} side="bottom" disabled={!canUndo}>
          <Button size="icon" variant="ghost" disabled={!canUndo} aria-label="Undo" onclick={onUndo}>
            <Icon name="undo" class="size-3.5" />
          </Button>
        </CanvasTooltip>

        <CanvasTooltip
          label="Redo"
          shortcut={isApple ? "⇧⌘Z" : "Ctrl+Shift+Z"}
          side="bottom"
          align={isGuest ? "end" : "center"}
          disabled={!canRedo}
        >
          <Button size="icon" variant="ghost" disabled={!canRedo} aria-label="Redo" onclick={onRedo}>
            <Icon name="redo" class="size-3.5" />
          </Button>
        </CanvasTooltip>
      {/if}
    </FloatingBar>

    {#if !readOnly && !isGuest}
      <FloatingBar class="min-w-0 shrink-0 gap-0.5">
        <CanvasTooltip label="Share board" side="bottom" align="end">
          <Button variant="ghost" class="max-md:size-7 max-md:p-0" onclick={onOpenShare}>
            <Icon name="share" class="size-3.5" />
            <span class="sr-only md:not-sr-only"><Copy id="toolbar.share" /></span>
          </Button>
        </CanvasTooltip>
      </FloatingBar>
    {/if}
  </div>
</div>
