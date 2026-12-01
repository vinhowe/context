<script lang="ts">
  import { CANVAS_Z } from "#lib/canvas-layers";
  import type { CanvasWidgetBindings } from "#lib/canvas-widget-bindings";
  import CardEditorOverlay from "#lib/components/CardEditorOverlay.svelte";
  import CardLayer from "#lib/components/CardLayer.svelte";
  import ConnectorLabelLayer from "#lib/components/ConnectorLabelLayer.svelte";
  import PeerCursors from "#lib/components/PeerCursors.svelte";
  import SectionLayer from "#lib/components/SectionLayer.svelte";
  import SelectionLayer from "#lib/components/SelectionLayer.svelte";
  import WidgetLayer from "#lib/components/WidgetLayer.svelte";
  import type { LiveAppFrameStatus } from "#lib/live-frames";
  import type { VimSubMode } from "#lib/live-preview";
  import type {
    EditSessionView,
    MathLayout,
    TextSpliceInput,
    VisibleConnector,
    VisibleSection,
  } from "#lib/wasm/bridge";
  import type { WidgetViewState } from "#lib/widget-session";

  interface Props {
    readOnly: boolean;
    visibleSections: VisibleSection[];
    visibleConnectors: VisibleConnector[];
    inlineEdit: { kind: "section" | "connector"; id: string } | null;
    widgetView: WidgetViewState;
    widgetBindings: CanvasWidgetBindings;
    widgetsInteractive?: boolean | undefined;
    liveFrameStatuses?: ReadonlyMap<string, LiveAppFrameStatus> | undefined;
    editSession: EditSessionView | null;
    vimMode: boolean;
    onVimSubModeChange?: ((mode: VimSubMode | null) => void) | undefined;
    layoutMath: (latex: string, display: boolean) => MathLayout | null;
    onCommitInlineEdit: (kind: "section" | "connector", id: string, value: string) => void;
    onCancelInlineEdit: (kind: "section" | "connector") => void;
    onSplice: (splice: TextSpliceInput) => void;
    onCloseEditor: () => void;
  }

  const p: Props = $props();
  let overlayCanvasEl: HTMLCanvasElement | undefined = $state();
  $effect(() => {
    const el = overlayCanvasEl ?? null;
    p.widgetBindings.setOverlayCanvas(el);
    return () => p.widgetBindings.setOverlayCanvas(null);
  });
</script>

<SectionLayer
  sections={p.visibleSections}
  editingSectionId={p.inlineEdit?.kind === "section" ? p.inlineEdit.id : null}
  onCommitTitle={(id, value) => p.onCommitInlineEdit("section", id, value)}
  onCancelEdit={() => p.onCancelInlineEdit("section")}
/>
<ConnectorLabelLayer
  connectors={p.visibleConnectors}
  editingConnectorId={p.inlineEdit?.kind === "connector" ? p.inlineEdit.id : null}
  onCommitLabel={(id, value) => p.onCommitInlineEdit("connector", id, value)}
  onCancelEdit={() => p.onCancelInlineEdit("connector")}
/>
<CardLayer />
<WidgetLayer
  widgets={p.widgetView.widgets}
  activeWidget={p.widgetView.active}
  liveIds={p.widgetView.liveIds}
  resetNonce={p.widgetView.resetNonce}
  readOnly={p.readOnly}
  widgetsInteractive={p.widgetsInteractive ?? !p.readOnly}
  widgetDrag={p.widgetBindings.widgetDrag}
  onWidgetWheel={p.widgetBindings.onWidgetWheel}
  liveFrameStatuses={p.liveFrameStatuses}
  onUpdateWidgetState={p.widgetBindings.updateWidgetState}
  onMessage={p.widgetBindings.widgetActions.onMessage}
  onTimeout={p.widgetBindings.widgetActions.onTimeout}
  onDone={p.widgetBindings.widgetActions.onDone}
/>
<canvas
  bind:this={overlayCanvasEl}
  aria-hidden="true"
  class="pointer-events-none absolute inset-0 block h-full w-full"
  style:z-index={CANVAS_Z.widgetOverlay}
></canvas>
{#if !p.readOnly}
  <SelectionLayer />
{/if}
{#if p.editSession}
  <CardEditorOverlay
    session={p.editSession}
    layoutMath={p.layoutMath}
    vimMode={p.vimMode}
    onVimSubModeChange={p.onVimSubModeChange}
    onSplice={p.onSplice}
    onClose={p.onCloseEditor}
  />
{/if}
<PeerCursors />
