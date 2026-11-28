<script lang="ts">
  import { Copy } from "@context/dev-review";
  import CanvasToolbar from "#lib/components/CanvasToolbar.svelte";
  import CommandPalette from "#lib/components/CommandPalette.svelte";
  import TextInspectorBar from "#lib/components/TextInspectorBar.svelte";
  import ToolConfigBar from "#lib/components/ToolConfigBar.svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import type { RendererBackend } from "#lib/gpu/types";
  import type { ToolMode } from "#lib/input";
  import type { SyncStatus } from "#lib/sync";
  import type {
    ActionDescriptor,
    CardStyle,
    EraserMode,
    SemanticNode,
    TextAlign,
    TextFont,
    ToolPrefsSnapshot,
  } from "#lib/wasm/bridge";

  interface Props {
    backend: RendererBackend;
    toolMode: ToolMode;
    toolPrefs: ToolPrefsSnapshot;
    activeTextStyle: CardStyle | null;
    isApple: boolean;
    zoomPercent: number;
    nodeCount: number;
    canUndo: boolean;
    canRedo: boolean;
    syncStatus: SyncStatus;
    syncPending: number;
    peerCount: number;
    paletteOpen: boolean;
    semanticNodes: SemanticNode[];
    searchPaletteActions: (query: string) => ActionDescriptor[];
    onTogglePalette: (open: boolean) => void;
    onRunAction: (actionId: string) => void;
    onSelectPenPreset: (index: number) => void;
    onSetPenPresetWidth: (index: number, width: number) => void;
    onSelectEraserPreset: (index: number) => void;
    onSetEraserPresetRadius: (index: number, radius: number) => void;
    onSetEraserMode: (mode: EraserMode) => void;
    onSelectColor: (index: number) => void;
    onAddColorOklch: (l: number, c: number, h: number) => void;
    onSetTextFont: (font: TextFont) => void;
    onSetTextAlign: (align: TextAlign) => void;
    onAdjustTextSize: (deltaPx: number) => void;
    onToggleTextChrome: () => void;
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
    onOpenPalette={() => p.onTogglePalette(true)}
    onRunAction={p.onRunAction}
  />

  {#if p.toolMode === "ink" || p.toolMode === "eraser"}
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

{#if p.activeTextStyle}
  <TextInspectorBar
    style={p.activeTextStyle}
    onSetFont={p.onSetTextFont}
    onSetAlign={p.onSetTextAlign}
    onAdjustSize={p.onAdjustTextSize}
    onToggleChrome={p.onToggleTextChrome}
  />
{:else if p.nodeCount === 0}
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
