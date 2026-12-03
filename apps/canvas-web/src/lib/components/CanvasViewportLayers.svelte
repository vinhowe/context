<script lang="ts">
  import { CANVAS_Z } from "#lib/canvas-layers";
  import type { CanvasSessionController } from "#lib/canvas-session.svelte";
  import CardEditorOverlay from "#lib/components/CardEditorOverlay.svelte";
  import ConnectorLabelLayer from "#lib/components/ConnectorLabelLayer.svelte";
  import SectionLayer from "#lib/components/SectionLayer.svelte";
  import WidgetLayer from "#lib/components/WidgetLayer.svelte";
  import WidgetTitleOverlay from "#lib/components/WidgetTitleOverlay.svelte";

  const { session }: { session: CanvasSessionController } = $props();
  let overlayCanvasEl: HTMLCanvasElement | undefined = $state();
  $effect(() => {
    const el = session.liveHtmlInCanvas ? null : (overlayCanvasEl ?? null);
    session.widgetBindings.setOverlayCanvas(el);
    return () => session.widgetBindings.setOverlayCanvas(null);
  });
  // invariant-ignore: no-unreasoned-effect -- forwards unified canvas interaction-yield state into the imperative WebGPU HtmlInCanvasPool scheduler
  $effect(() => {
    if (!session.canLiveHtmlInCanvas) return;
    session.renderer?.setLiveWidgetsYielded?.(session.liveWidgetsYielded);
  });
</script>

<SectionLayer
  sections={session.view.visibleSections}
  editingSectionId={session.editingSectionId}
  vimMode={session.toolPrefs.vim_mode}
  onVimSubModeChange={session.setVimSubMode}
  onCommitTitle={session.commitSectionTitle}
  onCancelEdit={session.cancelSectionEdit}
/>
<ConnectorLabelLayer
  connectors={session.view.visibleConnectors}
  editingConnectorId={session.editingConnectorId}
  vimMode={session.toolPrefs.vim_mode}
  onVimSubModeChange={session.setVimSubMode}
  onCommitLabel={session.commitConnectorLabel}
  onCancelEdit={session.cancelConnectorEdit}
/>
<WidgetTitleOverlay
  widgets={session.widgetView.widgets}
  editingWidgetId={session.editingWidgetId}
  vimMode={session.toolPrefs.vim_mode}
  onVimSubModeChange={session.setVimSubMode}
  onCommitTitle={session.commitWidgetTitle}
  onCancelEdit={session.cancelWidgetEdit}
/>
<WidgetLayer
  widgets={session.widgetView.widgets}
  activeWidget={session.widgetView.active}
  liveIds={session.widgetView.liveIds}
  resetNonce={session.widgetView.resetNonce}
  readOnly={session.bootSession.readOnly}
  widgetsInteractive={session.widgetsInteractive}
  cameraMoving={session.cameraMoving}
  yielded={session.liveWidgetsYielded}
  liveHtmlInCanvas={session.liveHtmlInCanvas}
  liveCanvasHost={session.widgetBindings.liveCanvasHost}
  onWidgetWheel={session.widgetBindings.onWidgetWheel}
  onWidgetPointer={session.onWidgetPointer}
  liveFrameStatuses={session.liveFrameStatuses}
  onUpdateWidgetState={session.updateWidgetState}
  onResizeWidgetNode={session.resizeWidgetNode}
  getWidgetHtml={session.widgetBindings.readWidgetHtml}
  onMessage={session.widgetActions.onMessage}
  onTimeout={session.widgetActions.onTimeout}
  onDone={session.widgetActions.onDone}
/>
{#if !session.liveHtmlInCanvas}
  <canvas
    bind:this={overlayCanvasEl}
    aria-hidden="true"
    class="pointer-events-none absolute inset-0 block h-full w-full"
    style:z-index={CANVAS_Z.widgetOverlay}
  ></canvas>
{/if}
{#if session.view.editSession}
  <CardEditorOverlay
    session={session.view.editSession}
    layoutMath={session.layoutMath}
    vimMode={session.toolPrefs.vim_mode}
    onVimSubModeChange={session.setVimSubMode}
    onSplice={session.applyTextSplice}
    onClose={session.closeEditor}
  />
{/if}
