<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Download, Eye, Layers, Redo2, Search, Share2, Undo2 } from "@lucide/svelte";
  import CanvasToolButtons from "#lib/components/CanvasToolButtons.svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import ShortcutHint from "#lib/components/ui/kbd/ShortcutHint.svelte";
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import type { ToolMode } from "#lib/input";
  import type { SyncStatus } from "#lib/sync";

  interface Props {
    toolMode: ToolMode;
    isApple: boolean;
    zoomPercent: number;
    canUndo: boolean;
    canRedo: boolean;
    syncStatus: SyncStatus;
    syncPending: number;
    isGuest: boolean;
    readOnly: boolean;
    currentBoardTitle: string;
    onOpenBoardSwitcher: () => void;
    onOpenPalette: () => void;
    onOpenShare: () => void;
    onRunAction: (actionId: string) => void;
  }

  const {
    toolMode,
    isApple,
    zoomPercent,
    canUndo,
    canRedo,
    syncStatus,
    syncPending,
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
</script>

<div class="flex items-center justify-between gap-2">
  <FloatingBar class="shrink-0">
    <span class="inline-flex h-8 items-center gap-2 px-2 text-xs font-semibold md:h-7 md:px-2.5">
      <Copy id="app.title" />
      <span
        role="status"
        aria-label={syncLabel.text}
        title={syncLabel.text}
        data-sync-status={syncStatus}
        class="size-2 shrink-0 rounded-full {syncDotClass}"
      ></span>
    </span>
    {#if !isGuest}
      <Separator />
      <Button
        data-board-switcher-trigger
        title={currentBoardTitle}
        aria-label="Switch board"
        class="size-8 p-0 text-muted-foreground hover:text-foreground md:h-7 md:w-auto md:gap-1.5 md:px-2"
        onclick={onOpenBoardSwitcher}
      >
        <Layers class="size-4 shrink-0 md:size-3.5" />
        <span class="sr-only"><Copy id="boards.switcher_button" /></span>
        <span class="hidden max-w-20 truncate md:inline lg:max-w-28 xl:max-w-36">{currentBoardTitle}</span>
      </Button>
    {/if}
    <Separator />
    <Button
      title="Command Palette ({isApple ? '⌘K' : 'Ctrl+K'})"
      class="size-8 gap-2 p-0 text-muted-foreground hover:text-foreground lg:h-7 lg:w-auto lg:pl-2 lg:pr-1"
      onclick={onOpenPalette}
    >
      <Search class="size-4 md:size-3.5" />
      <ShortcutHint shortcut={isApple ? "⌘K" : "Ctrl+K"} class="hidden lg:inline-flex" />
    </Button>
  </FloatingBar>

  <!-- Compact mobile top-right quick bar (zoom, undo/redo, share) so 375px screens never wrap or clip -->
  <FloatingBar class="md:hidden">
    <Button
      title="Reset zoom to 100%"
      class="h-8 min-w-11 px-1.5 tabular-nums text-muted-foreground hover:text-foreground"
      onclick={() => onRunAction("view.zoom_reset")}
    >
      <Copy id="toolbar.zoom_label" params={{ percent: zoomPercent }} />
    </Button>
    {#if readOnly}
      <Separator />
      <span class="inline-flex h-8 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground">
        <Eye class="size-3.5" />
        <Copy id="toolbar.view_only" />
      </span>
    {:else}
      <Separator />
      <Button disabled={!canUndo} title="Undo" class="size-8 p-0" onclick={() => onRunAction("edit.undo")}>
        <Undo2 class="size-4" />
      </Button>
      <Button disabled={!canRedo} title="Redo" class="size-8 p-0" onclick={() => onRunAction("edit.redo")}>
        <Redo2 class="size-4" />
      </Button>
      {#if !isGuest}
        <Button variant="outline" title="Share board" class="size-8 p-0" onclick={onOpenShare}>
          <Share2 class="size-4" />
          <span class="sr-only"><Copy id="toolbar.share" /></span>
        </Button>
      {/if}
    {/if}
  </FloatingBar>

  <!-- Full labeled desktop toolbar (md+) -->
  <FloatingBar class="no-scrollbar hidden min-w-0 max-w-full overflow-x-auto touch-pan-x md:inline-flex">
    {#if readOnly}
      <span class="inline-flex h-7 items-center gap-1.5 px-2.5 text-xs font-medium text-muted-foreground">
        <Eye class="size-3.5" />
        <Copy id="toolbar.view_only" />
      </span>
    {:else}
      <CanvasToolButtons {toolMode} {onRunAction} />

      <Button disabled={!canUndo} title="Undo" size="icon" onclick={() => onRunAction("edit.undo")}>
        <Undo2 class="size-3.5" />
      </Button>

      <Button disabled={!canRedo} title="Redo" size="icon" onclick={() => onRunAction("edit.redo")}>
        <Redo2 class="size-3.5" />
      </Button>

      {#if !isGuest}
        <Separator />

        <Button title="Export Trace" class="w-7 px-0 lg:w-auto lg:px-2" onclick={() => onRunAction("dev.export_trace")}>
          <Download class="size-3.5" />
          <span class="sr-only lg:not-sr-only"><Copy id="toolbar.export_trace" /></span>
        </Button>

        <Button variant="outline" title="Share board" class="w-7 px-0 lg:w-auto lg:px-2" onclick={onOpenShare}>
          <Share2 class="size-3.5" />
          <span class="sr-only lg:not-sr-only"><Copy id="toolbar.share" /></span>
        </Button>
      {/if}
    {/if}
  </FloatingBar>
</div>
