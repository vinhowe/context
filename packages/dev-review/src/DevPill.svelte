<script lang="ts">
  import { onMount } from "svelte";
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
    anchor?: PillAnchor | undefined;
    offset?: PillOffset | undefined;
    wrapperClass?: string | undefined;
    onToggleInspect: () => void;
    onRegionCapture: () => void;
    onQuickIssue: () => void;
    onToggleDrawer: () => void;
    onToggleBuild?: (() => void) | undefined;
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
    anchor = "bottom-right",
    offset,
    wrapperClass = "",
    onToggleInspect,
    onRegionCapture,
    onQuickIssue,
    onToggleDrawer,
    onToggleBuild,
    onCopyPrompt,
  }: Props = $props();

  const DRAG_THRESHOLD = 4;
  const storageKey = $derived(`context-dev-review:pill-pos:${app ?? "default"}`);

  let pillEl: HTMLDivElement | undefined = $state();
  let viewport = $state<BoxSize>(readViewportSize());
  let pillSize = $state<BoxSize>(DEFAULT_PILL_SIZE);
  let savedAnchor = $state<PillEdgeAnchor | null>(null);
  let drag: { startX: number; startY: number; dx: number; dy: number; moved: boolean } | null = null;

  function startDrag(e: PointerEvent): void {
    if (!pillEl || e.button !== 0) return;
    e.preventDefault();
    const rect = pillEl.getBoundingClientRect();
    drag = { startX: e.clientX, startY: e.clientY, dx: e.clientX - rect.left, dy: e.clientY - rect.top, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function moveDrag(e: PointerEvent): void {
    if (!drag) return;
    const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    if (!drag.moved && dist < DRAG_THRESHOLD) return;
    drag.moved = true;
    viewport = readViewportSize();
    pillSize = readPillSize(pillEl);
    savedAnchor = anchorFromCoords({ x: e.clientX - drag.dx, y: e.clientY - drag.dy }, viewport, pillSize);
  }

  function finishDrag(onClick?: () => void): void {
    if (!drag) return;
    const wasDrag = drag.moved;
    drag = null;
    if (wasDrag) savePillAnchor(storageKey, savedAnchor);
    else onClick?.();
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
  const shortSha = $derived(buildCommit ? buildCommit.slice(0, 7) : "");
  const buildLabel = $derived(buildBranch ?? shortSha);
  const buildOffMain = $derived(Boolean(buildDirty || (buildBranch && buildBranch !== "main")));
  const buildTitle = $derived(
    [buildBranch, shortSha, buildDirty ? "dirty" : ""].filter(Boolean).join(", ") || "Build info",
  );
</script>

<div
  bind:this={pillEl}
  data-dev-overlay="true"
  data-dev-pill="true"
  data-custom-pos={savedAnchor ? "true" : undefined}
  class="dr-pill {wrapperClass}"
  style={posStyle}
>
  {#if !inspecting}
    <button
      type="button"
      tabindex={-1}
      aria-label="New issue with screenshot ({keyN})"
      title="New issue + screenshot ({keyN}, drag pill to move)"
      class="dr-orb"
      onpointerdown={startDrag}
      onpointermove={moveDrag}
      onpointerup={() => finishDrag(onQuickIssue)}
      onpointercancel={() => finishDrag()}
      ondblclick={resetPos}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6">
        <path d="M8 3v10M3 8h10" stroke-linecap="round" />
      </svg>
      {#if openPinCount > 0}
        <span class="dr-orb-badge">{openPinCount}</span>
      {/if}
    </button>
    <button
      type="button"
      tabindex={-1}
      aria-label="Drag to highlight screenshot region ({keyS})"
      title="Highlight region ({keyS})"
      class="dr-orb"
      onpointerdown={startDrag}
      onpointermove={moveDrag}
      onpointerup={() => finishDrag(onRegionCapture)}
      onpointercancel={() => finishDrag()}
      ondblclick={resetPos}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
        <rect x="2.5" y="2.5" width="11" height="11" rx="2" stroke-dasharray="2.5 2" />
      </svg>
    </button>
    <button
      type="button"
      tabindex={-1}
      aria-label="Inspect element or copy ({keyI})"
      title="Inspect element or copy ({keyI}, drag to highlight)"
      class="dr-orb"
      onpointerdown={startDrag}
      onpointermove={moveDrag}
      onpointerup={() => finishDrag(onToggleInspect)}
      onpointercancel={() => finishDrag()}
      ondblclick={resetPos}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
        <circle cx="8" cy="8" r="5" />
        <path d="M8 1v2.5M8 12.5V15M1 8h2.5M12.5 8H15" stroke-linecap="round" />
      </svg>
    </button>
    {#if buildLabel && onToggleBuild}
      <span class="dr-divider" aria-hidden="true"></span>
      <button
        type="button"
        tabindex={-1}
        data-build-chip="true"
        aria-expanded={buildOpen}
        aria-label="Build info ({buildTitle})"
        class="dr-build-chip {buildOffMain ? 'dr-build-chip-branch' : ''} {buildOpen ? 'dr-build-chip-open' : ''}"
        onpointerdown={startDrag}
        onpointermove={moveDrag}
        onpointerup={() => finishDrag(onToggleBuild)}
        onpointercancel={() => finishDrag()}
        ondblclick={resetPos}
      >
        <span class="dr-build-chip-label">{buildLabel}</span>
        {#if buildDirty}
          <span class="dr-build-dirty-dot" aria-hidden="true"></span>
        {/if}
      </button>
    {/if}
  {:else}
    <button
      type="button"
      tabindex={-1}
      aria-pressed={inspecting}
      title="Exit inspect (Esc or {keyI})"
      class="dr-pill-btn dr-pill-active"
      onpointerdown={(e) => e.preventDefault()}
      onclick={onToggleInspect}
    >
      <span>Inspecting</span>
      {#if draftCount > 0}<span class="dr-count">{draftCount}</span>{/if}
    </button>
    <button
      type="button"
      tabindex={-1}
      title="Open issues drawer ({feedbackFileLabel})"
      class="dr-pill-btn"
      onpointerdown={(e) => e.preventDefault()}
      onclick={onToggleDrawer}
    >
      <span class="dr-num">{openPinCount}</span>
    </button>
    {#if openPinCount > 0}
      <button
        type="button"
        tabindex={-1}
        title="Copy prompt for agent"
        class="dr-pill-btn dr-pill-copy"
        onpointerdown={(e) => e.preventDefault()}
        onclick={onCopyPrompt}
      >
        <span>{copiedPrompt ? "Copied" : "Copy"}</span>
      </button>
    {/if}
  {/if}
</div>

<style>
  .dr-pill {
    position: fixed;
    z-index: 93;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 3px;
    border-radius: 9999px;
    border: 1px solid #3f3f46;
    background: rgba(10, 10, 10, 0.94);
    color: #e4e4e7;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
    backdrop-filter: blur(12px);
    font-family:
      ui-sans-serif,
      system-ui,
      -apple-system,
      sans-serif;
  }
  .dr-orb {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 9999px;
    background: transparent;
    color: inherit;
    cursor: pointer;
    touch-action: none;
  }
  .dr-orb:hover,
  .dr-pill-btn:hover {
    background: #27272a;
  }
  .dr-orb-badge {
    position: absolute;
    top: -4px;
    right: -4px;
    min-width: 14px;
    height: 14px;
    padding: 0 3px;
    border-radius: 9999px;
    background: #fbbf24;
    color: #09090b;
    font-size: 9px;
    font-weight: 700;
    line-height: 14px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .dr-pill-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 9px;
    border-radius: 9999px;
    border: none;
    background: transparent;
    color: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }
  .dr-pill-active {
    background: #fbbf24;
    color: #09090b;
  }
  .dr-pill-active:hover {
    background: #f59e0b;
  }
  .dr-pill-copy {
    background: #27272a;
    color: #f4f4f5;
  }
  .dr-count {
    border-radius: 9999px;
    background: rgba(9, 9, 11, 0.8);
    padding: 2px 6px;
    font-size: 10px;
    line-height: 1;
    color: #fcd34d;
    font-variant-numeric: tabular-nums;
  }
  .dr-num {
    font-variant-numeric: tabular-nums;
  }
  .dr-divider {
    width: 1px;
    height: 16px;
    margin: 0 2px;
    background: #27272a;
    flex-shrink: 0;
  }
  .dr-build-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    max-width: 120px;
    padding: 0 8px;
    border-radius: 9999px;
    border: 1px solid transparent;
    background: transparent;
    color: #a1a1aa;
    font-size: 11px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
    touch-action: none;
  }
  .dr-build-chip:hover {
    background: #27272a;
    color: #f4f4f5;
  }
  .dr-build-chip-branch {
    border-color: rgba(251, 191, 36, 0.42);
    background: rgba(251, 191, 36, 0.12);
    color: #fcd34d;
  }
  .dr-build-chip-branch:hover {
    background: rgba(251, 191, 36, 0.22);
    color: #fde68a;
  }
  .dr-build-chip-open {
    border-color: #52525b;
    background: #27272a;
    color: #fafafa;
  }
  .dr-build-chip-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dr-build-dirty-dot {
    width: 5px;
    height: 5px;
    border-radius: 9999px;
    background: #fbbf24;
    flex-shrink: 0;
  }
</style>
