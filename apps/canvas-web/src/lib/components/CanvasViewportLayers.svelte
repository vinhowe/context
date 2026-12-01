<script lang="ts">
  import { CANVAS_Z } from "#lib/canvas-layers";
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
  import type { WidgetLayerActions, WidgetViewState } from "#lib/widget-session";

  interface Props {
    readOnly: boolean;
    visibleSections: VisibleSection[];
    editingSectionId: string | null;
    visibleConnectors: VisibleConnector[];
    editingConnectorId: string | null;
    widgetView: WidgetViewState;
    widgetActions: WidgetLayerActions;
    liveFrameStatuses?: ReadonlyMap<string, LiveAppFrameStatus> | undefined;
    onUpdateWidgetState?: ((nodeId: string, stateJson: string, summary?: string | null) => void) | undefined;
    editSession: EditSessionView | null;
    vimMode: boolean;
    onVimSubModeChange?: ((mode: VimSubMode | null) => void) | undefined;
    layoutMath: (latex: string, display: boolean) => MathLayout | null;
    onCommitSectionTitle: (nodeId: string, title: string) => void;
    onCancelSectionEdit: () => void;
    onCommitConnectorLabel: (nodeId: string, label: string) => void;
    onCancelConnectorEdit: () => void;
    onSplice: (splice: TextSpliceInput) => void;
    onCloseEditor: () => void;
    onOverlayCanvas?: ((el: HTMLCanvasElement | null) => void) | undefined;
  }

  const p: Props = $props();
  let overlayCanvasEl: HTMLCanvasElement | undefined = $state();
  $effect(() => {
    const el = overlayCanvasEl ?? null;
    p.onOverlayCanvas?.(el);
    return () => p.onOverlayCanvas?.(null);
  });
</script>

<SectionLayer
  sections={p.visibleSections}
  editingSectionId={p.editingSectionId}
  onCommitTitle={p.onCommitSectionTitle}
  onCancelEdit={p.onCancelSectionEdit}
/>
<ConnectorLabelLayer
  connectors={p.visibleConnectors}
  editingConnectorId={p.editingConnectorId}
  onCommitLabel={p.onCommitConnectorLabel}
  onCancelEdit={p.onCancelConnectorEdit}
/>
<CardLayer />
<WidgetLayer
  widgets={p.widgetView.widgets}
  activeWidget={p.widgetView.active}
  sandboxNonce={p.widgetView.nonce}
  readOnly={p.readOnly}
  liveFrameStatuses={p.liveFrameStatuses}
  onUpdateWidgetState={p.onUpdateWidgetState}
  onMessage={p.widgetActions.onMessage}
  onTimeout={p.widgetActions.onTimeout}
  onDone={p.widgetActions.onDone}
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
