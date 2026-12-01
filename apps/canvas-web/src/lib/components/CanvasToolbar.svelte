<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Download, Eye, Layers, Redo2, Search, Share2, Undo2 } from "@lucide/svelte";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import PresenceAvatars from "#lib/components/PresenceAvatars.svelte";
  import { Button, FloatingBar, Separator } from "@context/ui";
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
      ? "bg-emerald-500"
      : syncStatus === "syncing"
        ? "bg-amber-400 animate-pulse"
        : "bg-muted-foreground/40",
  );

  const onUndo = (): void => onRunAction("edit.undo");
  const onRedo = (): void => onRunAction("edit.redo");
</script>

<div data-canvas-toolbar class="flex min-w-0 flex-nowrap items-center justify-between gap-1.5 sm:gap-2">
  <FloatingBar class="min-w-0 shrink gap-0.5 sm:gap-1">
    <span class="ui-trim inline-flex h-7 items-center gap-1.5 px-1.5 text-xs font-semibold min-[440px]:px-2.5">
      <span class="sr-only min-[440px]:not-sr-only"><Copy id="app.title" /></span>
      <CanvasTooltip label={syncLabel.text} side="bottom" align="start">
        <span
          role="status"
          aria-label={syncLabel.text}
          data-sync-status={syncStatus}
          class="size-1.5 shrink-0 rounded-full {syncDotClass}"
        ></span>
      </CanvasTooltip>
    </span>
    {#if !isGuest}
      <Separator />
      <CanvasTooltip label={currentBoardTitle} side="bottom" align="start">
        <Button
          variant="ghost"
          data-board-switcher-trigger
          aria-label="Switch board: {currentBoardTitle}"
          class="size-7 min-w-0 p-0 text-muted-foreground hover:text-foreground md:h-7 md:w-auto md:gap-1.5 md:px-2"
          onclick={onOpenBoardSwitcher}
        >
          <Layers class="size-3.5 shrink-0" />
          <span class="sr-only"><Copy id="boards.switcher_button" /></span>
          <span class="hidden min-w-0 max-w-20 truncate md:inline lg:max-w-28 xl:max-w-36">{currentBoardTitle}</span>
        </Button>
      </CanvasTooltip>
    {/if}
    <Separator />
    <CanvasTooltip label="Command Palette" shortcut={isApple ? "⌘K" : "Ctrl+K"} side="bottom" align="start">
      <Button
        variant="ghost"
        aria-label="Command Palette"
        class="size-7 p-0 text-muted-foreground hover:text-foreground"
        onclick={onOpenPalette}
      >
        <Search class="size-3.5" />
      </Button>
    </CanvasTooltip>
  </FloatingBar>

  <FloatingBar class="ml-auto min-w-0 shrink-0 gap-0.5 sm:gap-1">
    {#if remotePeers.length > 0}
      <span class="hidden items-center gap-0.5 min-[340px]:inline-flex sm:gap-1">
        <PresenceAvatars peers={remotePeers} />
        <Separator />
      </span>
    {/if}

    <CanvasTooltip label="Reset zoom" shortcut={isApple ? "⌘0" : "Ctrl+0"} side="bottom">
      <Button
        variant="ghost"
        aria-label="Reset zoom to 100%"
        class="hidden h-7 min-w-10 px-1.5 tabular-nums text-muted-foreground hover:text-foreground min-[310px]:inline-flex md:w-14 md:px-0"
        onclick={() => onRunAction("view.zoom_reset")}
      >
        <Copy id="toolbar.zoom_label" params={{ percent: zoomPercent }} />
      </Button>
    </CanvasTooltip>

    <Separator class="hidden min-[310px]:block" />

    {#if readOnly}
      <span class="ui-trim inline-flex h-7 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground">
        <Eye class="size-3.5" />
        <Copy id="toolbar.view_only" />
      </span>
    {:else}
      <CanvasTooltip label="Undo" shortcut={isApple ? "⌘Z" : "Ctrl+Z"} side="bottom" disabled={!canUndo}>
        <Button variant="ghost" disabled={!canUndo} aria-label="Undo" class="size-7 p-0" onclick={onUndo}>
          <Undo2 class="size-3.5" />
        </Button>
      </CanvasTooltip>

      <CanvasTooltip
        label="Redo"
        shortcut={isApple ? "⇧⌘Z" : "Ctrl+Shift+Z"}
        side="bottom"
        align={isGuest ? "end" : "center"}
        disabled={!canRedo}
      >
        <Button variant="ghost" disabled={!canRedo} aria-label="Redo" class="size-7 p-0" onclick={onRedo}>
          <Redo2 class="size-3.5" />
        </Button>
      </CanvasTooltip>

      {#if !isGuest}
        <Separator />

        <CanvasTooltip label="Export trace" side="bottom">
          <Button variant="ghost" class="hidden px-2 md:inline-flex" onclick={() => onRunAction("dev.export_trace")}>
            <Download class="size-3.5" />
            <Copy id="toolbar.export_trace" />
          </Button>
        </CanvasTooltip>

        <CanvasTooltip label="Share board" side="bottom" align="end">
          <Button variant="outline" class="size-7 p-0 md:h-7 md:w-auto md:px-2" onclick={onOpenShare}>
            <Share2 class="size-3.5" />
            <span class="sr-only md:not-sr-only"><Copy id="toolbar.share" /></span>
          </Button>
        </CanvasTooltip>
      {/if}
    {/if}
  </FloatingBar>
</div>
