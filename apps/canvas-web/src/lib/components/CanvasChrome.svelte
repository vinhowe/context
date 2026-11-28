<script lang="ts">
  import { Copy } from "@context/dev-review";
  import CanvasToolbar from "#lib/components/CanvasToolbar.svelte";
  import CommandPalette from "#lib/components/CommandPalette.svelte";
  import ShareDialog from "#lib/components/ShareDialog.svelte";
  import ToolConfigBar from "#lib/components/ToolConfigBar.svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import type { RendererBackend } from "#lib/gpu/types";
  import type { GuestAuthError } from "#lib/guest";
  import type { ToolMode } from "#lib/input";
  import type { SyncStatus } from "#lib/sync";
  import type { ActionDescriptor, EraserMode, SemanticNode, ToolPrefsSnapshot } from "#lib/wasm/bridge";

  interface Props {
    boardId: string;
    backend: RendererBackend;
    toolMode: ToolMode;
    toolPrefs: ToolPrefsSnapshot;
    isApple: boolean;
    zoomPercent: number;
    nodeCount: number;
    canUndo: boolean;
    canRedo: boolean;
    syncStatus: SyncStatus;
    syncPending: number;
    peerCount: number;
    isGuest: boolean;
    readOnly: boolean;
    guestError: GuestAuthError | null;
    shareOpen: boolean;
    paletteOpen: boolean;
    semanticNodes: SemanticNode[];
    searchPaletteActions: (query: string) => ActionDescriptor[];
    onTogglePalette: (open: boolean) => void;
    onToggleShare: (open: boolean) => void;
    onRunAction: (actionId: string) => void;
    onSelectPenPreset: (index: number) => void;
    onSetPenPresetWidth: (index: number, width: number) => void;
    onSelectEraserPreset: (index: number) => void;
    onSetEraserPresetRadius: (index: number, radius: number) => void;
    onSetEraserMode: (mode: EraserMode) => void;
    onSelectColor: (index: number) => void;
    onAddColorOklch: (l: number, c: number, h: number) => void;
  }

  const p: Props = $props();
</script>

<header class="pointer-events-none fixed inset-x-0 top-4 z-20 flex flex-col gap-2 px-4">
  <CanvasToolbar
    backend={p.backend}
    toolMode={p.toolMode}
    isApple={p.isApple}
    canUndo={p.canUndo}
    canRedo={p.canRedo}
    syncStatus={p.syncStatus}
    syncPending={p.syncPending}
    peerCount={p.peerCount}
    isGuest={p.isGuest}
    readOnly={p.readOnly}
    onOpenPalette={() => p.onTogglePalette(true)}
    onOpenShare={() => p.onToggleShare(true)}
    onRunAction={p.onRunAction}
  />

  {#if !p.readOnly && (p.toolMode === "ink" || p.toolMode === "eraser")}
    <div class="flex justify-end">
      <ToolConfigBar
        toolMode={p.toolMode}
        prefs={p.toolPrefs}
        onSelectPenPreset={p.onSelectPenPreset}
        onSetPenPresetWidth={p.onSetPenPresetWidth}
        onSelectEraserPreset={p.onSelectEraserPreset}
        onSetEraserPresetRadius={p.onSetEraserPresetRadius}
        onSetEraserMode={p.onSetEraserMode}
        onSelectColor={p.onSelectColor}
        onAddColorOklch={p.onAddColorOklch}
      />
    </div>
  {/if}
</header>

<div class="pointer-events-none fixed bottom-4 left-4 z-20">
  <FloatingBar>
    <Button
      title="Reset zoom to 100%"
      class="w-14 px-0 tabular-nums text-muted-foreground hover:text-foreground"
      onclick={() => p.onRunAction("view.zoom_reset")}
    >
      <Copy id="toolbar.zoom_label" params={{ percent: p.zoomPercent }} />
    </Button>
  </FloatingBar>
</div>

{#if p.nodeCount === 0}
  <div
    class="pointer-events-none fixed inset-x-0 bottom-5 z-10 flex justify-center px-4 text-center text-xs text-muted-foreground"
  >
    <div class="inline-flex h-7 items-center rounded-full border border-border bg-surface/90 px-3">
      <Copy id="empty.board_hint" />
    </div>
  </div>
{/if}

<CommandPalette
  open={p.paletteOpen}
  search={p.searchPaletteActions}
  onRun={p.onRunAction}
  onClose={() => p.onTogglePalette(false)}
/>

{#if !p.isGuest}
  <ShareDialog open={p.shareOpen} boardId={p.boardId} onClose={() => p.onToggleShare(false)} />
{/if}

{#if p.guestError}
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-background/90 px-4 backdrop-blur-sm">
    <div
      role="alertdialog"
      aria-modal="true"
      class="w-full max-w-sm rounded-[var(--radius-panel)] border border-border bg-surface p-5 shadow-xl"
    >
      <h1 class="text-sm font-semibold text-foreground">
        <Copy id={p.guestError === "expired" ? "guest.expired_title" : "guest.revoked_title"} />
      </h1>
      <p class="mt-1.5 text-xs text-muted-foreground">
        <Copy id={p.guestError === "expired" ? "guest.expired_body" : "guest.revoked_body"} />
      </p>
    </div>
  </div>
{/if}

<div class="sr-only" role="application" aria-label="Infinite canvas">
  {#each p.semanticNodes as node (node.id)}
    <article aria-label={node.label}>
      {#if node.heading_level}
        <div role="heading" aria-level={node.heading_level}>{node.label}</div>
      {:else}
        <div>{node.label}</div>
      {/if}
    </article>
  {/each}
</div>
