<script lang="ts">
  import { onMount } from "svelte";
  import type { PillAnchor, PillOffset } from "./feedback.svelte";
  import { buildPillStyle, clampPillCoords, loadPillCoords, type PillCoords, savePillCoords } from "./pill-position";

  interface Props {
    app?: string | undefined;
    inspecting: boolean;
    draftCount: number;
    openPinCount: number;
    copiedPrompt: boolean;
    feedbackFileLabel: string;
    anchor?: PillAnchor | undefined;
    offset?: PillOffset | undefined;
    wrapperClass?: string | undefined;
    onToggleInspect: () => void;
    onToggleDrawer: () => void;
    onCopyPrompt: () => void;
  }

  const {
    app,
    inspecting,
    draftCount,
    openPinCount,
    copiedPrompt,
    feedbackFileLabel,
    anchor = "bottom-right",
    offset,
    wrapperClass = "",
    onToggleInspect,
    onToggleDrawer,
    onCopyPrompt,
  }: Props = $props();

  const DRAG_THRESHOLD = 4;
  const storageKey = $derived(`context-dev-review:pill-pos:${app ?? "default"}`);

  let pillEl: HTMLDivElement | undefined = $state();
  let expanded = $state(false);
  let customPos = $state<PillCoords | null>(null);
  let drag: { startX: number; startY: number; dx: number; dy: number; moved: boolean } | null = null;

  function startDrag(e: PointerEvent): void {
    if (!pillEl || e.button !== 0) return;
    const rect = pillEl.getBoundingClientRect();
    drag = { startX: e.clientX, startY: e.clientY, dx: e.clientX - rect.left, dy: e.clientY - rect.top, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function moveDrag(e: PointerEvent): void {
    if (!drag) return;
    const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    if (!drag.moved && dist < DRAG_THRESHOLD) return;
    drag.moved = true;
    customPos = clampPillCoords(pillEl, e.clientX - drag.dx, e.clientY - drag.dy);
  }

  function finishDrag(toggleOnClick: boolean): void {
    if (!drag) return;
    const wasDrag = drag.moved;
    drag = null;
    if (wasDrag) savePillCoords(storageKey, customPos);
    else if (toggleOnClick) expanded = !expanded;
  }

  function resetPos(): void {
    customPos = null;
    savePillCoords(storageKey, null);
  }

  onMount(() => {
    customPos = loadPillCoords(storageKey, pillEl);
    const onResize = (): void => {
      if (customPos) customPos = clampPillCoords(pillEl, customPos.x, customPos.y);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  });

  const isOpen = $derived(expanded || inspecting);
  const posStyle = $derived(buildPillStyle(customPos, anchor, offset));
</script>

<div bind:this={pillEl} data-dev-overlay="true" class="dr-pill {wrapperClass}" style={posStyle}>
  {#if !isOpen}
    <button
      type="button"
      aria-label="Open dev review tools (drag to move, double-click to reset)"
      title="Dev review (click to open, drag to move, Alt+Shift+I to inspect)"
      class="dr-orb"
      onpointerdown={startDrag}
      onpointermove={moveDrag}
      onpointerup={() => finishDrag(true)}
      onpointercancel={() => finishDrag(false)}
      ondblclick={resetPos}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
        <circle cx="8" cy="8" r="5" />
        <path d="M8 1v2.5M8 12.5V15M1 8h2.5M12.5 8H15" stroke-linecap="round" />
      </svg>
      {#if openPinCount > 0}
        <span class="dr-orb-badge">{openPinCount}</span>
      {/if}
    </button>
  {:else}
    <button
      type="button"
      aria-label="Drag dev review toolbar (double-click to reset)"
      title="Drag to move (double-click to reset)"
      class="dr-grip"
      onpointerdown={startDrag}
      onpointermove={moveDrag}
      onpointerup={() => finishDrag(false)}
      onpointercancel={() => finishDrag(false)}
      ondblclick={resetPos}
    >
      <svg viewBox="0 0 8 14" width="8" height="14" fill="currentColor">
        <circle cx="2" cy="3" r="1.1" />
        <circle cx="6" cy="3" r="1.1" />
        <circle cx="2" cy="7" r="1.1" />
        <circle cx="6" cy="7" r="1.1" />
        <circle cx="2" cy="11" r="1.1" />
        <circle cx="6" cy="11" r="1.1" />
      </svg>
    </button>

    <button
      type="button"
      aria-pressed={inspecting}
      title="Toggle dev inspect (Alt+Shift+I)"
      class="dr-pill-btn {inspecting ? 'dr-pill-active' : ''}"
      onclick={onToggleInspect}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
        <circle cx="8" cy="8" r="5" />
        <path d="M8 1v2.5M8 12.5V15M1 8h2.5M12.5 8H15" stroke-linecap="round" />
      </svg>
      <span>{inspecting ? "Inspecting" : "Inspect"}</span>
      {#if draftCount > 0}
        <span class="dr-count">{draftCount}</span>
      {/if}
    </button>

    <button
      type="button"
      title="Open agent feedback queue ({feedbackFileLabel})"
      class="dr-pill-btn"
      onclick={onToggleDrawer}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
        <path d="M2.5 3.5h11v7.5H6l-3.5 2.5V3.5z" stroke-linejoin="round" />
      </svg>
      <span class="dr-num">{openPinCount}</span>
    </button>

    {#if openPinCount > 0}
      <button
        type="button"
        title="Copy structured feedback prompt for agent"
        class="dr-pill-btn dr-pill-copy"
        onclick={onCopyPrompt}
      >
        <span>{copiedPrompt ? "Copied" : "Copy prompt"}</span>
      </button>
    {/if}

    {#if !inspecting}
      <button
        type="button"
        aria-label="Collapse dev review toolbar"
        class="dr-collapse"
        onclick={() => {
          expanded = false;
        }}
      >
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6">
          <path d="M4 4l8 8M12 4l-8 8" stroke-linecap="round" />
        </svg>
      </button>
    {/if}
  {/if}
</div>

<style>
  .dr-pill {
    position: fixed;
    z-index: 9993;
    display: flex;
    align-items: center;
    gap: 4px;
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
  .dr-orb:hover {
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
  .dr-grip,
  .dr-collapse {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 9999px;
    background: transparent;
    color: #71717a;
    touch-action: none;
  }
  .dr-grip {
    cursor: grab;
  }
  .dr-grip:active {
    cursor: grabbing;
  }
  .dr-collapse {
    cursor: pointer;
  }
  .dr-grip:hover,
  .dr-collapse:hover {
    color: #e4e4e7;
  }
  .dr-pill-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px;
    border-radius: 9999px;
    border: none;
    background: transparent;
    color: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }
  .dr-pill-btn:hover {
    background: #27272a;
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
  .dr-pill-copy:hover {
    background: #3f3f46;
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
</style>
