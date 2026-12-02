<script lang="ts">
  import { onMount } from "svelte";
  import CaptureHud from "./CaptureHud.svelte";
  import { type CopyReviewAdapter, getCopyStore } from "./copy-store.svelte";
  import DevBuildPopover from "./DevBuildPopover.svelte";
  import DevFeedbackDrawer from "./DevFeedbackDrawer.svelte";
  import DevInspectorPopover from "./DevInspectorPopover.svelte";
  import DevPill from "./DevPill.svelte";
  import { devFeedback, type PillAnchor, type PillOffset } from "./feedback.svelte";
  import { pickInspectTarget } from "./inspect";
  import { isEditableTarget, resolveOverlayShortcut } from "./shortcuts.ts";
  import { rectFromDrag, viewportRectToNormBox } from "./shot-annotate.ts";
  import { createHttpReviewTransport, type ReviewTransport } from "./transport.ts";
  import { MIN_VIDEO_RECT_PX } from "./video-recorder.ts";
  import VideoRecordingHud from "./VideoRecordingHud.svelte";

  interface Props {
    copy?: CopyReviewAdapter | undefined;
    app?: string | undefined;
    branch?: string | undefined;
    commit?: string | undefined;
    dirty?: boolean | undefined;
    transport?: ReviewTransport | undefined;
    feedbackEndpoint?: string | undefined;
    feedbackFileLabel?: string | undefined;
    anchor?: PillAnchor | undefined;
    offset?: PillOffset | undefined;
    class?: string | undefined;
  }

  const {
    copy,
    app,
    branch,
    commit,
    dirty,
    transport,
    feedbackEndpoint = "/__dev/feedback",
    feedbackFileLabel,
    anchor = "bottom-right",
    offset,
    class: wrapperClass,
  }: Props = $props();

  const contextCopy = getCopyStore();
  const activeCopy = $derived(copy ?? contextCopy);

  let copiedPrompt = $state(false);
  let dragStart = $state<{ x: number; y: number } | null>(null);
  let dragRect = $state<{ x: number; y: number; width: number; height: number } | null>(null);

  function toggleInspect(): void {
    devFeedback.regionCapturing = false;
    const next = devFeedback.toggleInspect();
    if (activeCopy) activeCopy.reviewMode = next;
  }

  function stopInspect(): void {
    devFeedback.stopInspect();
    devFeedback.cancelCapture();
    dragStart = null;
    dragRect = null;
    if (activeCopy) activeCopy.reviewMode = false;
  }

  function handleOverlayDown(e: PointerEvent): void {
    if (e.button !== 0 || devFeedback.selected) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragStart = { x: e.clientX, y: e.clientY };
    dragRect = null;
  }

  function handleOverlayMove(e: PointerEvent): void {
    if (dragStart) {
      const r = rectFromDrag(dragStart.x, dragStart.y, e.clientX, e.clientY);
      if (r.width >= 8 || r.height >= 8) dragRect = r;
      return;
    }
    if (!devFeedback.inspecting || devFeedback.selected) return;
    devFeedback.hovered = pickInspectTarget(e.clientX, e.clientY);
  }

  function finishDragBox(box: { x: number; y: number; width: number; height: number } | null): boolean {
    if (devFeedback.regionCapturing && devFeedback.captureMode === "video") {
      if (box && box.width >= MIN_VIDEO_RECT_PX && box.height >= MIN_VIDEO_RECT_PX) {
        void devFeedback.startAreaVideo(box);
      }
      return true;
    }
    if (!box || box.width < 8 || box.height < 8) return false;
    void devFeedback.openQuickWithHighlight(viewportRectToNormBox(box));
    return true;
  }

  function handleOverlayUp(e: PointerEvent): void {
    const start = dragStart;
    const box = dragRect;
    dragStart = null;
    dragRect = null;
    if (finishDragBox(box)) return;
    if (!start || !devFeedback.inspecting) return;
    const picked = pickInspectTarget(e.clientX, e.clientY);
    devFeedback.selectTarget(picked);
    devFeedback.hovered = picked;
  }

  async function copyAgentPrompt(): Promise<void> {
    await navigator.clipboard.writeText(devFeedback.formatPromptForAgent());
    copiedPrompt = true;
    setTimeout(() => {
      copiedPrompt = false;
    }, 1500);
  }

  function startRegionCapture(): void {
    const returnToDrawer = devFeedback.drawerOpen;
    devFeedback.stopInspect();
    dragStart = null;
    dragRect = null;
    if (activeCopy) activeCopy.reviewMode = false;
    devFeedback.startRegionCapture("screenshot", returnToDrawer);
  }

  function handleEscape(e: KeyboardEvent): void {
    if (devFeedback.isRecording) {
      e.preventDefault();
      e.stopPropagation();
      devFeedback.cancelCapture();
    } else if (devFeedback.selected) {
      e.preventDefault();
      e.stopPropagation();
      devFeedback.selectTarget(null);
    } else if (devFeedback.inspecting || devFeedback.regionCapturing) {
      e.preventDefault();
      e.stopPropagation();
      stopInspect();
    } else if (devFeedback.drawerOpen) {
      e.preventDefault();
      e.stopPropagation();
      devFeedback.drawerOpen = false;
    } else if (devFeedback.buildPopoverOpen) {
      e.preventDefault();
      e.stopPropagation();
      devFeedback.buildPopoverOpen = false;
    }
  }

  function canToggleVideoMode(e: KeyboardEvent): boolean {
    return devFeedback.regionCapturing && !dragStart && devFeedback.canCaptureVideo && e.key.toLowerCase() === "v";
  }

  function handleActiveCaptureKey(e: KeyboardEvent): boolean {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    if (devFeedback.isRecording && e.key === "Enter" && !isEditableTarget(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      void devFeedback.stopAreaVideo();
      return true;
    }
    if (canToggleVideoMode(e)) {
      e.preventDefault();
      e.stopPropagation();
      devFeedback.setCaptureMode(devFeedback.captureMode === "video" ? "screenshot" : "video");
      return true;
    }
    return false;
  }

  function handleWindowKeyDown(e: KeyboardEvent): void {
    if (e.key === "Escape") return handleEscape(e);
    if (handleActiveCaptureKey(e)) return;
    const action = resolveOverlayShortcut(e);
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    if (action === "inspect") toggleInspect();
    else if (action === "quick") void devFeedback.openQuickIssue(true);
    else startRegionCapture();
  }

  onMount(() => {
    const activeTransport = transport ?? createHttpReviewTransport(feedbackEndpoint);
    activeCopy?.setTransport?.(activeTransport, app);
    devFeedback.configure({
      endpoint: feedbackEndpoint,
      feedbackLabel: feedbackFileLabel,
      app,
      branch,
      commit,
      dirty,
      transport: activeTransport,
      onCopyOverrides: (overrides) => activeCopy?.applyOverrides?.(overrides),
    });
    void devFeedback.load();
    window.addEventListener("keydown", handleWindowKeyDown, true);
    return () => window.removeEventListener("keydown", handleWindowKeyDown, true);
  });
</script>

{#if devFeedback.inspecting || devFeedback.regionCapturing}
  <div
    data-dev-overlay="true"
    data-dev-shield="true"
    role="presentation"
    class="dr-shield"
    onpointerdown={handleOverlayDown}
    onpointermove={handleOverlayMove}
    onpointerup={handleOverlayUp}
    onpointercancel={() => {
      dragStart = null;
      dragRect = null;
    }}
  ></div>
{/if}

<CaptureHud dragging={dragRect !== null} onCancel={stopInspect} />
<VideoRecordingHud />

{#if dragRect}
  <div
    data-dev-overlay="true"
    class="dr-highlight dr-drag-box {devFeedback.captureMode === 'video' ? 'dr-drag-video' : ''}"
    style="left: {dragRect.x}px; top: {dragRect.y}px; width: {dragRect.width}px; height: {dragRect.height}px;"
  ></div>
{:else if devFeedback.inspecting && (devFeedback.selected ?? devFeedback.hovered)}
  {@const active = devFeedback.selected ?? devFeedback.hovered}
  {#if active}
    <div
      data-dev-overlay="true"
      class="dr-highlight"
      style="left: {active.rect.x - 2}px; top: {active.rect.y - 2}px; width: {active.rect.width + 4}px; height: {active
        .rect.height + 4}px;"
    >
      <div class="dr-badge">
        {active.copyId ? `copy:${active.copyId}` : active.tag}
        {#if active.svelteLoc}
          <span class="dr-badge-loc">{active.svelteLoc}</span>
        {/if}
      </div>
    </div>
  {/if}
{/if}

{#if devFeedback.selected}
  <DevInspectorPopover target={devFeedback.selected} copy={activeCopy} />
{/if}

{#if devFeedback.drawerOpen}
  <DevFeedbackDrawer />
{/if}

{#if devFeedback.buildPopoverOpen}
  <DevBuildPopover />
{/if}

<DevPill
  {app}
  inspecting={devFeedback.inspecting}
  draftCount={activeCopy?.draftCount ?? 0}
  openPinCount={devFeedback.openPins.length}
  {copiedPrompt}
  feedbackFileLabel={devFeedback.feedbackLabel}
  buildBranch={devFeedback.buildBranch}
  buildCommit={devFeedback.buildCommit}
  buildDirty={devFeedback.buildDirty}
  buildOpen={devFeedback.buildPopoverOpen}
  pendingUpdate={devFeedback.pendingUpdate}
  restartingUpdate={devFeedback.restartingUpdate}
  {anchor}
  {offset}
  {wrapperClass}
  onToggleInspect={toggleInspect}
  onRegionCapture={startRegionCapture}
  onQuickIssue={() => void devFeedback.openQuickIssue(true)}
  onToggleDrawer={() => {
    devFeedback.buildPopoverOpen = false;
    devFeedback.drawerOpen = !devFeedback.drawerOpen;
  }}
  onToggleBuild={() => devFeedback.toggleBuildPopover()}
  onRestartUpdate={() => devFeedback.restartToUpdate()}
  onCopyPrompt={() => void copyAgentPrompt()}
/>

<style>
  .dr-shield {
    position: fixed;
    inset: 0;
    z-index: 90;
    cursor: crosshair;
    user-select: none;
    touch-action: none;
  }
  .dr-drag-box {
    box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.35);
    background: transparent;
  }
  .dr-drag-video {
    border-color: #ef4444;
  }
  .dr-highlight {
    pointer-events: none;
    position: fixed;
    z-index: 92;
    border-radius: 5px;
    border: 2px solid #fbbf24;
    background: rgba(251, 191, 36, 0.1);
    box-sizing: border-box;
  }
  .dr-badge {
    position: absolute;
    top: -24px;
    left: 0;
    white-space: nowrap;
    border-radius: 4px;
    background: #09090b;
    padding: 2px 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10px;
    color: #fcd34d;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  }
  .dr-badge-loc {
    margin-left: 6px;
    color: #a1a1aa;
  }
</style>
