<script lang="ts">
  import { Copy } from "@context/dev-review";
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
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import type { RendererBackend } from "#lib/gpu/types";
  import type { ToolMode } from "#lib/input";
  import type { SyncStatus } from "#lib/sync";

  interface Props {
    backend: RendererBackend;
    toolMode: ToolMode;
    isApple: boolean;
    canUndo: boolean;
    canRedo: boolean;
    syncStatus: SyncStatus;
    syncPending: number;
    peerCount: number;
    isGuest: boolean;
    readOnly: boolean;
    onOpenPalette: () => void;
    onOpenShare: () => void;
    onRunAction: (actionId: string) => void;
  }

  const {
    backend,
    toolMode,
    isApple,
    canUndo,
    canRedo,
    syncStatus,
    syncPending,
    peerCount,
    isGuest,
    readOnly,
    onOpenPalette,
    onOpenShare,
    onRunAction,
  }: Props = $props();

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
    <span class="inline-flex h-7 items-center px-2.5 text-xs font-semibold">
      <Copy id="app.title" />
    </span>
    <Separator />
    <Button
      title="Command Palette ({isApple ? '⌘K' : 'Ctrl+K'})"
      class="gap-1.5 text-muted-foreground hover:text-foreground"
      onclick={onOpenPalette}
    >
      <Search class="size-3.5" />
      <kbd class="font-mono text-[10px]">{isApple ? "⌘K" : "Ctrl+K"}</kbd>
    </Button>
    <Separator />
    <span class="inline-flex h-7 items-center px-2 text-xs text-muted-foreground">
      <Copy id="status.renderer" variant={backend} />
    </span>
    <span class="inline-flex h-7 items-center gap-1.5 pr-2.5 text-xs text-muted-foreground">
      <span class="size-1.5 rounded-full {syncDotClass}" aria-hidden="true"></span>
      <Copy id="status.sync" variant={syncStatus} params={{ pending: syncPending }} />
      {#if peerCount > 0}
        <span class="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-foreground">
          +{peerCount}
        </span>
      {/if}
    </span>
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
