<script lang="ts">
  import { CANVAS_Z } from "#lib/canvas-layers";
  import type { CanvasSessionController } from "#lib/canvas-session.svelte";
  import CardEditorOverlay from "#lib/components/CardEditorOverlay.svelte";
  import CommentPinLayer from "#lib/components/CommentPinLayer.svelte";
  import CommentThreadPopover from "#lib/components/CommentThreadPopover.svelte";
  import InlineTitleLayer from "#lib/components/InlineTitleLayer.svelte";
  import WidgetLayer from "#lib/components/WidgetLayer.svelte";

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

<InlineTitleLayer {session} />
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
    onPan={session.panViewportBy}
    onClose={session.closeEditor}
  />
{/if}
<CommentPinLayer
  clusters={session.commentsCtrl.overlay.clusters}
  activeThreadId={session.commentsCtrl.activeThreadId}
  draftPin={session.commentsCtrl.draftPin}
  readOnly={session.bootSession.readOnly}
  commentsVisible={session.commentsCtrl.overlay.comments_visible}
  onSelectCluster={session.commentsCtrl.selectCluster}
  onMoveAnchor={session.commentsCtrl.actions.moveAnchor}
/>
<CommentThreadPopover
  thread={session.commentsCtrl.activeThread}
  draftPin={session.commentsCtrl.draftPin}
  viewport={session.viewportSize ?? { width: 1280, height: 800 }}
  readOnly={session.bootSession.readOnly}
  canNavigate={session.commentsCtrl.overlay.open_count + session.commentsCtrl.overlay.resolved_count > 1}
  onCreateComment={session.commentsCtrl.createFromDraft}
  onReply={session.commentsCtrl.actions.reply}
  onEditMessage={session.commentsCtrl.actions.editMessage}
  onDeleteMessage={session.commentsCtrl.actions.deleteMessage}
  onDeleteThread={session.commentsCtrl.deleteThread}
  onToggleReaction={session.commentsCtrl.actions.toggleReaction}
  onSetResolved={session.commentsCtrl.actions.setResolved}
  onNavigate={session.commentsCtrl.navigate}
  onClose={session.commentsCtrl.closePopover}
/>
