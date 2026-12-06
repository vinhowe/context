<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  import { onMount } from "svelte";
  import Copy from "./Copy.svelte";
  import DevBuildControls from "./DevBuildControls.svelte";
  import type { PillAnchor, PillOffset } from "./feedback.svelte";
  import {
    anchorFromCoords,
    type BoxSize,
    buildPillStyle,
    DEFAULT_PILL_SIZE,
    loadPillAnchor,
    type PillEdgeAnchor,
    readPillSize,
    readViewportSize,
    savePillAnchor,
  } from "./pill-position";
  import { overlayShortcutLabel } from "./shortcuts.ts";
  import type { ReviewPendingUpdate } from "./transport.ts";

  interface Props {
    app?: string | undefined;
    inspecting: boolean;
    draftCount: number;
    openPinCount: number;
    copiedPrompt: boolean;
    feedbackFileLabel: string;
    buildBranch?: string | undefined;
    buildCommit?: string | undefined;
    buildDirty?: boolean | undefined;
    buildOpen?: boolean | undefined;
    pendingUpdate?: ReviewPendingUpdate | null | undefined;
    restartingUpdate?: boolean | undefined;
    anchor?: PillAnchor | undefined;
    offset?: PillOffset | undefined;
    wrapperClass?: string | undefined;
    onToggleInspect: () => void;
    onRegionCapture: () => void;
    onQuickIssue: () => void;
    onToggleDrawer: () => void;
    onToggleBuild?: (() => void) | undefined;
    onRestartUpdate?: (() => void) | undefined;
    onCopyPrompt: () => void;
  }

  const {
    app,
    inspecting,
    draftCount,
    openPinCount,
    copiedPrompt,
    feedbackFileLabel,
    buildBranch,
    buildCommit,
    buildDirty = false,
    buildOpen = false,
    pendingUpdate = null,
    restartingUpdate = false,
    anchor = "bottom-right",
    offset,
    wrapperClass = "",
    onToggleInspect,
    onRegionCapture,
    onQuickIssue,
    onToggleDrawer,
    onToggleBuild,
    onRestartUpdate,
    onCopyPrompt,
  }: Props = $props();

  const DRAG_THRESHOLD = 4;
  const storageKey = $derived(`context-dev-review:pill-pos:${app ?? "default"}`);

  let pillEl: HTMLDivElement | undefined = $state();
  let viewport = $state<BoxSize>(readViewportSize());
  let pillSize = $state<BoxSize>(DEFAULT_PILL_SIZE);
  let savedAnchor = $state<PillEdgeAnchor | null>(null);
  let drag: { startX: number; startY: number; dx: number; dy: number; moved: boolean } | null = null;
  let suppressNextClick = false;

  function startDrag(e: PointerEvent): void {
    if (inspecting || !pillEl || e.button !== 0) return;
    e.preventDefault();
    const rect = pillEl.getBoundingClientRect();
    drag = { startX: e.clientX, startY: e.clientY, dx: e.clientX - rect.left, dy: e.clientY - rect.top, moved: false };
  }

  function moveDrag(e: PointerEvent): void {
    if (!drag || !pillEl) return;
    const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    if (!drag.moved && dist < DRAG_THRESHOLD) return;
    if (!drag.moved) {
      drag.moved = true;
      pillEl.setPointerCapture(e.pointerId);
    }
    viewport = readViewportSize();
    pillSize = readPillSize(pillEl);
    savedAnchor = anchorFromCoords({ x: e.clientX - drag.dx, y: e.clientY - drag.dy }, viewport, pillSize);
  }

  function finishDrag(): void {
    if (!drag) return;
    const wasDrag = drag.moved;
    drag = null;
    if (wasDrag) {
      savePillAnchor(storageKey, savedAnchor);
      suppressNextClick = true;
      queueMicrotask(() => {
        suppressNextClick = false;
      });
    }
  }

  function handleClickCapture(e: MouseEvent): void {
    if (!suppressNextClick) return;
    suppressNextClick = false;
    e.preventDefault();
    e.stopPropagation();
  }

  function resetPos(): void {
    savedAnchor = null;
    savePillAnchor(storageKey, null);
  }

  onMount(() => {
    const syncLayout = (): void => {
      viewport = readViewportSize();
      pillSize = readPillSize(pillEl);
    };
    syncLayout();
    savedAnchor = loadPillAnchor(storageKey, viewport, pillSize);
    window.addEventListener("resize", syncLayout);
    const observer = typeof ResizeObserver !== "undefined" && pillEl ? new ResizeObserver(syncLayout) : null;
    if (pillEl) observer?.observe(pillEl);
    return () => {
      window.removeEventListener("resize", syncLayout);
      observer?.disconnect();
    };
  });

  const posStyle = $derived(buildPillStyle({ saved: savedAnchor, anchor, offset, viewport, pill: pillSize }));
  const keyN = overlayShortcutLabel("N");
  const keyS = overlayShortcutLabel("S");
  const keyI = overlayShortcutLabel("I");
</script>

<!-- design-ignore: web/no-clickable-div -- container coordinates drag vs click across child buttons -->
<div
  bind:this={pillEl}
  role="presentation"
  data-dev-overlay="true"
  data-dev-pill="true"
  data-custom-pos={savedAnchor ? "true" : undefined}
  class="fixed z-93 flex items-center gap-0.5 rounded-full border border-border bg-popover/95 p-1 font-sans text-popover-foreground shadow-xl backdrop-blur-md {wrapperClass}"
  style={posStyle}
  onpointerdown={startDrag}
  onpointermove={moveDrag}
  onpointerup={finishDrag}
  onpointercancel={finishDrag}
  onclickcapture={handleClickCapture}
  ondblclick={resetPos}
>
  {#if !inspecting}
    <Tooltip label="New issue + screenshot (drag pill to move)" shortcut={keyN} side="top">
      <button
        type="button"
        tabindex={-1}
        aria-label="New issue with screenshot ({keyN})"
        class="relative inline-flex size-7 cursor-pointer touch-none items-center justify-center rounded-full bg-transparent text-inherit hover:bg-accent hover:text-accent-foreground"
        onclick={onQuickIssue}
      >
        <Icon name="plus" size={14} strokeWidth={1.8} />
        {#if openPinCount > 0}
          <span
            class="absolute -top-1 -right-1 h-3.5 min-w-3.5 rounded-full bg-warning px-0.5 text-center text-3xs leading-3.5 font-bold text-primary-foreground tabular-nums"
          >
            {openPinCount}
          </span>
        {/if}
      </button>
    </Tooltip>
    <Tooltip label="Highlight region" shortcut={keyS} side="top">
      <button
        type="button"
        tabindex={-1}
        aria-label="Drag to highlight screenshot region ({keyS})"
        class="relative inline-flex size-7 cursor-pointer touch-none items-center justify-center rounded-full bg-transparent text-inherit hover:bg-accent hover:text-accent-foreground"
        onclick={onRegionCapture}
      >
        <Icon name="scan" size={14} strokeWidth={1.7} />
      </button>
    </Tooltip>
    <Tooltip label="Inspect element or copy (drag to highlight)" shortcut={keyI} side="top">
      <button
        type="button"
        tabindex={-1}
        aria-label="Inspect element or copy ({keyI})"
        class="relative inline-flex size-7 cursor-pointer touch-none items-center justify-center rounded-full bg-transparent text-inherit hover:bg-accent hover:text-accent-foreground"
        onclick={onToggleInspect}
      >
        <Icon name="scan-search" size={14} strokeWidth={1.7} />
      </button>
    </Tooltip>
    <DevBuildControls
      branch={buildBranch}
      commit={buildCommit}
      dirty={buildDirty}
      open={buildOpen}
      {pendingUpdate}
      {restartingUpdate}
      {onToggleBuild}
      {onRestartUpdate}
    />
  {:else}
    <Tooltip label="Exit inspect" shortcut={keyI} side="top">
      <button
        type="button"
        tabindex={-1}
        aria-pressed={inspecting}
        class="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-warning px-2.5 text-xs font-medium text-primary-foreground hover:bg-warning/90"
        onpointerdown={(e) => e.preventDefault()}
        onclick={onToggleInspect}
      >
        <Copy id="dev.pill.inspecting" />
        {#if draftCount > 0}
          <span class="rounded-full bg-popover/85 px-1.5 py-0.5 text-3xs leading-none text-warning tabular-nums">
            {draftCount}
          </span>
        {/if}
      </button>
    </Tooltip>
    <Tooltip label="Open issues drawer ({feedbackFileLabel})" side="top">
      <button
        type="button"
        tabindex={-1}
        class="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-transparent px-2.5 text-xs font-medium text-inherit hover:bg-accent hover:text-accent-foreground"
        onpointerdown={(e) => e.preventDefault()}
        onclick={onToggleDrawer}
      >
        <span class="tabular-nums">{openPinCount}</span>
      </button>
    </Tooltip>
    {#if openPinCount > 0}
      <Tooltip label="Copy prompt for agent" side="top">
        <button
          type="button"
          tabindex={-1}
          class="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-secondary px-2.5 text-xs font-medium text-secondary-foreground hover:bg-accent hover:text-accent-foreground"
          onpointerdown={(e) => e.preventDefault()}
          onclick={onCopyPrompt}
        >
          <span>{copiedPrompt ? "Copied" : "Copy"}</span>
        </button>
      </Tooltip>
    {/if}
  {/if}
</div>
