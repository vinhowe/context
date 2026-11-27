<script lang="ts">
  import { onMount } from "svelte";
  import type { PillCorner } from "./feedback.svelte";

  interface Props {
    inspecting: boolean;
    draftCount: number;
    openPinCount: number;
    copiedPrompt: boolean;
    feedbackFileLabel: string;
    defaultCorner?: PillCorner | undefined;
    onToggleInspect: () => void;
    onToggleDrawer: () => void;
    onCopyPrompt: () => void;
  }

  const {
    inspecting,
    draftCount,
    openPinCount,
    copiedPrompt,
    feedbackFileLabel,
    defaultCorner = "bottom-right",
    onToggleInspect,
    onToggleDrawer,
    onCopyPrompt,
  }: Props = $props();

  const STORAGE_KEY = "context-dev-review:pill-pos";
  const MARGIN = 8;

  let pillEl: HTMLDivElement | undefined = $state();
  let customPos = $state<{ x: number; y: number } | null>(null);
  let dragOffset: { dx: number; dy: number } | null = null;

  function clampToViewport(x: number, y: number): { x: number; y: number } {
    const w = pillEl?.offsetWidth ?? 180;
    const h = pillEl?.offsetHeight ?? 38;
    return {
      x: Math.max(MARGIN, Math.min(window.innerWidth - w - MARGIN, x)),
      y: Math.max(MARGIN, Math.min(window.innerHeight - h - MARGIN, y)),
    };
  }

  function loadSavedPos(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || !("x" in parsed) || !("y" in parsed)) return;
      if (typeof parsed.x === "number" && typeof parsed.y === "number") {
        customPos = clampToViewport(parsed.x, parsed.y);
      }
    } catch {
      customPos = null;
    }
  }

  function savePos(pos: { x: number; y: number } | null): void {
    try {
      if (pos) localStorage.setItem(STORAGE_KEY, JSON.stringify(pos));
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }

  function onGripDown(e: PointerEvent): void {
    if (!pillEl) return;
    const rect = pillEl.getBoundingClientRect();
    dragOffset = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  function onGripMove(e: PointerEvent): void {
    if (!dragOffset) return;
    customPos = clampToViewport(e.clientX - dragOffset.dx, e.clientY - dragOffset.dy);
  }

  function onGripUp(): void {
    if (!dragOffset) return;
    dragOffset = null;
    savePos(customPos);
  }

  function resetPos(): void {
    customPos = null;
    savePos(null);
  }

  onMount(() => {
    loadSavedPos();
    const onResize = (): void => {
      if (customPos) customPos = clampToViewport(customPos.x, customPos.y);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  });

  const posStyle = $derived(
    customPos ? `left: ${customPos.x}px; top: ${customPos.y}px; right: auto; bottom: auto;` : "",
  );
</script>

<div bind:this={pillEl} data-dev-overlay="true" class="dr-pill dr-corner-{defaultCorner}" style={posStyle}>
  <button
    type="button"
    aria-label="Drag dev review toolbar (double-click to reset)"
    title="Drag to move (double-click to reset)"
    class="dr-grip"
    onpointerdown={onGripDown}
    onpointermove={onGripMove}
    onpointerup={onGripUp}
    onpointercancel={onGripUp}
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
</div>

<style>
  .dr-pill {
    position: fixed;
    z-index: 9993;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px;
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
  .dr-corner-bottom-right {
    bottom: 16px;
    right: 16px;
  }
  .dr-corner-bottom-left {
    bottom: 16px;
    left: 16px;
  }
  .dr-corner-top-right {
    top: 16px;
    right: 16px;
  }
  .dr-corner-top-left {
    top: 16px;
    left: 16px;
  }
  .dr-grip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 28px;
    margin-left: 2px;
    padding: 0;
    border: none;
    border-radius: 9999px;
    background: transparent;
    color: #71717a;
    cursor: grab;
    touch-action: none;
  }
  .dr-grip:hover {
    color: #d4d4d8;
  }
  .dr-grip:active {
    cursor: grabbing;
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
