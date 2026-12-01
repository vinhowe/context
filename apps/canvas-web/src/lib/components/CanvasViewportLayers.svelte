<script lang="ts">
  import type { CanvasSessionController } from "#lib/canvas-session.svelte";
  import CardEditorOverlay from "#lib/components/CardEditorOverlay.svelte";
  import CardLayer from "#lib/components/CardLayer.svelte";
  import ConnectorLabelLayer from "#lib/components/ConnectorLabelLayer.svelte";
  import PeerCursors from "#lib/components/PeerCursors.svelte";
  import SectionLayer from "#lib/components/SectionLayer.svelte";
  import SelectionLayer from "#lib/components/SelectionLayer.svelte";
  import WidgetLayer from "#lib/components/WidgetLayer.svelte";

  const { session }: { session: CanvasSessionController } = $props();
</script>

<SectionLayer
  sections={session.view.visibleSections}
  editingSectionId={session.editingSectionId}
  onCommitTitle={session.commitSectionTitle}
  onCancelEdit={session.cancelSectionEdit}
/>
<ConnectorLabelLayer
  connectors={session.view.visibleConnectors}
  editingConnectorId={session.editingConnectorId}
  onCommitLabel={session.commitConnectorLabel}
  onCancelEdit={session.cancelConnectorEdit}
/>
<CardLayer />
<WidgetLayer
  widgets={session.widgetView.widgets}
  activeWidget={session.widgetView.active}
  sandboxNonce={session.widgetView.nonce}
  readOnly={session.bootSession.readOnly}
  liveFrameStatuses={session.liveFrameStatuses}
  onUpdateWidgetState={session.updateWidgetState}
  onMessage={session.widgetActions.onMessage}
  onTimeout={session.widgetActions.onTimeout}
  onDone={session.widgetActions.onDone}
/>
{#if !session.bootSession.readOnly}
  <SelectionLayer />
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
<PeerCursors />
