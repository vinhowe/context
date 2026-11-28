<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Download, Eye, Redo2, Search, Share2, Undo2 } from "@lucide/svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import ShortcutHint from "#lib/components/ui/kbd/ShortcutHint.svelte";
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import type { SyncStatus } from "#lib/sync";

  interface Props {
    isApple: boolean;
    zoomPercent: number;
    canUndo: boolean;
    canRedo: boolean;
    syncStatus: SyncStatus;
    syncPending: number;
    isGuest: boolean;
    readOnly: boolean;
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
    isGuest,
    readOnly,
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
  <FloatingBar>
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
    <Separator />
    <Button
      title="Command Palette ({isApple ? '⌘K' : 'Ctrl+K'})"
      class="size-8 gap-2 p-0 text-muted-foreground hover:text-foreground md:h-7 md:w-auto md:pl-2 md:pr-1"
      onclick={onOpenPalette}
    >
      <Search class="size-4 md:size-3.5" />
      <ShortcutHint shortcut={isApple ? "⌘K" : "Ctrl+K"} class="hidden md:inline-flex" />
    </Button>
  </FloatingBar>

  <FloatingBar>
    <Button
      title="Reset zoom to 100%"
      class="h-8 min-w-11 px-1.5 tabular-nums text-muted-foreground hover:text-foreground md:h-7 md:w-14 md:px-0"
      onclick={() => onRunAction("view.zoom_reset")}
    >
      <Copy id="toolbar.zoom_label" params={{ percent: zoomPercent }} />
    </Button>

    <Separator />

    {#if readOnly}
      <span
        class="inline-flex h-8 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground md:h-7 md:px-2.5"
      >
        <Eye class="size-3.5" />
        <Copy id="toolbar.view_only" />
      </span>
    {:else}
      <Button
        disabled={!canUndo}
        title="Undo ({isApple ? '⌘Z' : 'Ctrl+Z'})"
        class="size-8 p-0 md:size-7"
        onclick={() => onRunAction("edit.undo")}
      >
        <Undo2 class="size-4 md:size-3.5" />
      </Button>

      <Button
        disabled={!canRedo}
        title="Redo ({isApple ? '⇧⌘Z' : 'Ctrl+Shift+Z'})"
        class="size-8 p-0 md:size-7"
        onclick={() => onRunAction("edit.redo")}
      >
        <Redo2 class="size-4 md:size-3.5" />
      </Button>

      {#if !isGuest}
        <Separator />

        <Button title="Export Trace" class="hidden px-2 md:inline-flex" onclick={() => onRunAction("dev.export_trace")}>
          <Download class="size-3.5" />
          <Copy id="toolbar.export_trace" />
        </Button>

        <Button variant="outline" title="Share board" class="size-8 p-0 md:h-7 md:w-auto md:px-2" onclick={onOpenShare}>
          <Share2 class="size-4 md:size-3.5" />
          <span class="sr-only md:not-sr-only"><Copy id="toolbar.share" /></span>
        </Button>
      {/if}
    {/if}
  </FloatingBar>
</div>
