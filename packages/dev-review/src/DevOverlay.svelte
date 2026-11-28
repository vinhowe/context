<script lang="ts">
  import { onMount } from "svelte";
  import { type CopyReviewAdapter, getCopyStore } from "./copy-store.svelte";
  import DevFeedbackDrawer from "./DevFeedbackDrawer.svelte";
  import DevInspectorPopover from "./DevInspectorPopover.svelte";
  import DevPill from "./DevPill.svelte";
  import { devFeedback, type PillAnchor, type PillOffset } from "./feedback.svelte";
  import { pickInspectTarget } from "./inspect";
  import { rectFromDrag, viewportRectToNormBox } from "./shot-annotate.ts";
  import { createHttpReviewTransport, type ReviewTransport } from "./transport.ts";

  interface Props {
    copy?: CopyReviewAdapter | undefined;
    app?: string | undefined;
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
    devFeedback.regionCapturing = false;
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

  function handleOverlayUp(e: PointerEvent): void {
    const start = dragStart;
    const box = dragRect;
    dragStart = null;
    dragRect = null;
    if (box && box.width >= 8 && box.height >= 8) {
      void devFeedback.openQuickWithHighlight(viewportRectToNormBox(box));
      return;
    }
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
    stopInspect();
    devFeedback.regionCapturing = true;
  }

  function handleEscape(e: KeyboardEvent): void {
    if (devFeedback.selected) {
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
    }
  }

  const SHORTCUT_KEYS = new Set(["i", "n", "s"]);
  const SHORTCUT_CODES: Readonly<Record<string, string>> = { KeyI: "i", KeyN: "n", KeyS: "s" };

  function resolveShortcut(e: KeyboardEvent): string | null {
    if (!e.altKey || !e.shiftKey || e.metaKey || e.ctrlKey) return null;
    const k = SHORTCUT_CODES[e.code] ?? e.key.toLowerCase();
    return SHORTCUT_KEYS.has(k) ? k : null;
  }

  function handleWindowKeyDown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      handleEscape(e);
      return;
    }
    const key = resolveShortcut(e);
    if (!key) return;
    e.preventDefault();
    e.stopPropagation();
    if (key === "i") toggleInspect();
    else if (key === "n") void devFeedback.openQuickIssue(true);
    else startRegionCapture();
  }

  onMount(() => {
    const activeTransport = transport ?? createHttpReviewTransport(feedbackEndpoint);
    activeCopy?.setTransport?.(activeTransport, app);
    devFeedback.configure({
      endpoint: feedbackEndpoint,
      feedbackLabel: feedbackFileLabel,
      app,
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
  >
    {#if devFeedback.regionCapturing && !dragRect}
      <div class="dr-region-hint">Drag to highlight a region (Esc to cancel)</div>
    {/if}
  </div>
{/if}

{#if dragRect}
  <div
    data-dev-overlay="true"
    class="dr-highlight dr-drag-box"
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

<DevPill
  {app}
  inspecting={devFeedback.inspecting}
  draftCount={activeCopy?.draftCount ?? 0}
  openPinCount={devFeedback.openPins.length}
  {copiedPrompt}
  feedbackFileLabel={devFeedback.feedbackLabel}
  {anchor}
  {offset}
  {wrapperClass}
  onToggleInspect={toggleInspect}
  onRegionCapture={() => {
    stopInspect();
    devFeedback.regionCapturing = true;
  }}
  onQuickIssue={() => void devFeedback.openQuickIssue(true)}
  onToggleDrawer={() => {
    devFeedback.drawerOpen = !devFeedback.drawerOpen;
  }}
  onCopyPrompt={() => void copyAgentPrompt()}
/>

<style>
  .dr-shield {
    position: fixed;
    inset: 0;
    z-index: 9990;
    cursor: crosshair;
    user-select: none;
    touch-action: none;
  }
  .dr-region-hint {
    position: fixed;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    border-radius: 9999px;
    border: 1px solid #3f3f46;
    background: rgba(9, 9, 11, 0.92);
    color: #f4f4f5;
    padding: 5px 12px;
    font-family:
      ui-sans-serif,
      system-ui,
      -apple-system,
      sans-serif;
    font-size: 12px;
    pointer-events: none;
  }
  .dr-drag-box {
    box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.35);
    background: transparent;
  }
  .dr-highlight {
    pointer-events: none;
    position: fixed;
    z-index: 9992;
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
