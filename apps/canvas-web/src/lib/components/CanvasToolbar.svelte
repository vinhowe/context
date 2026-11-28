<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import {
    Download,
    Eraser,
    Eye,
    Hand,
    MousePointer2,
    PenTool,
    Plus,
    Redo2,
    Search,
    Share2,
    Type,
    Undo2,
  } from "@lucide/svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import ShortcutHint from "#lib/components/ui/kbd/ShortcutHint.svelte";
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import type { ToolMode } from "#lib/input";
  import type { SyncStatus } from "#lib/sync";

  interface Props {
    toolMode: ToolMode;
    isApple: boolean;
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
    toolMode,
    isApple,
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

<div class="flex flex-wrap items-center justify-between gap-2">
  <FloatingBar>
    <span class="inline-flex h-7 items-center gap-2 px-2.5 text-xs font-semibold">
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
      class="gap-2 pl-2 pr-1 text-muted-foreground hover:text-foreground"
      onclick={onOpenPalette}
    >
      <Search class="size-3.5" />
      <ShortcutHint shortcut={isApple ? "⌘K" : "Ctrl+K"} />
    </Button>
  </FloatingBar>

  <FloatingBar>
    {#if readOnly}
      <span class="inline-flex h-7 items-center gap-1.5 px-2.5 text-xs font-medium text-muted-foreground">
        <Eye class="size-3.5" />
        <Copy id="toolbar.view_only" />
      </span>
    {:else}
      <Button
        variant={toolMode === "select" ? "default" : "ghost"}
        aria-pressed={toolMode === "select"}
        title="Select (V)"
        onclick={() => onRunAction("tool.select")}
      >
        <MousePointer2 class="size-3.5" />
        <Copy id="toolbar.tool_select" />
      </Button>

      <Button
        variant={toolMode === "hand" ? "default" : "ghost"}
        aria-pressed={toolMode === "hand"}
        title="Hand / Pan (H)"
        onclick={() => onRunAction("tool.hand")}
      >
        <Hand class="size-3.5" />
        <Copy id="toolbar.tool_hand" />
      </Button>

      <Button
        variant={toolMode === "text" ? "default" : "ghost"}
        aria-pressed={toolMode === "text"}
        title="Text (T)"
        onclick={() => onRunAction("tool.text")}
      >
        <Type class="size-3.5" />
        <Copy id="toolbar.tool_text" />
      </Button>

      <Button
        variant={toolMode === "ink" ? "default" : "ghost"}
        aria-pressed={toolMode === "ink"}
        title="Ink (P)"
        onclick={() => onRunAction("tool.ink")}
      >
        <PenTool class="size-3.5" />
        <Copy id="toolbar.tool_ink" />
      </Button>

      <Button
        variant={toolMode === "eraser" ? "default" : "ghost"}
        aria-pressed={toolMode === "eraser"}
        title="Erase (E)"
        onclick={() => onRunAction("tool.eraser")}
      >
        <Eraser class="size-3.5" />
        <Copy id="toolbar.tool_eraser" />
      </Button>

      <Separator />

      <Button title="New Card (S)" onclick={() => onRunAction("board.create_card")}>
        <Plus class="size-3.5" />
        <Copy id="toolbar.add_card" />
      </Button>

      <Button disabled={!canUndo} title="Undo" onclick={() => onRunAction("edit.undo")}>
        <Undo2 class="size-3.5" />
        <Copy id="toolbar.undo" />
      </Button>

      <Button disabled={!canRedo} title="Redo" onclick={() => onRunAction("edit.redo")}>
        <Redo2 class="size-3.5" />
        <Copy id="toolbar.redo" />
      </Button>

      {#if !isGuest}
        <Separator />

        <Button onclick={() => onRunAction("dev.export_trace")}>
          <Download class="size-3.5" />
          <Copy id="toolbar.export_trace" />
        </Button>

        <Button variant="outline" title="Share board" onclick={onOpenShare}>
          <Share2 class="size-3.5" />
          <Copy id="toolbar.share" />
        </Button>
      {/if}
    {/if}
  </FloatingBar>
</div>
