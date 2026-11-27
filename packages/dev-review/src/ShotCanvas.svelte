<script lang="ts">
  import type { NormBox, ShotMode } from "./shot-annotate.ts";

  interface Props {
    previewUrl: string;
    boxes: readonly NormBox[];
    mode: ShotMode;
    maxHeightPx: number;
    onAddBox: (box: NormBox) => void;
  }

  const { previewUrl, boxes, mode, maxHeightPx, onAddBox }: Props = $props();

  let imgEl: HTMLImageElement | undefined = $state();
  let dragging = $state<{ startX: number; startY: number; curX: number; curY: number } | null>(null);

  function toNorm(clientX: number, clientY: number): { x: number; y: number } | null {
    if (!imgEl) return null;
    const r = imgEl.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (clientY - r.top) / r.height)),
    };
  }

  function onDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    const pt = toNorm(e.clientX, e.clientY);
    if (!pt) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragging = { startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y };
  }

  function onMove(e: PointerEvent): void {
    if (!dragging) return;
    const pt = toNorm(e.clientX, e.clientY);
    if (pt) dragging = { ...dragging, curX: pt.x, curY: pt.y };
  }

  function onUp(): void {
    if (!dragging) return;
    const d = dragging;
    dragging = null;
    const box: NormBox = {
      x: Math.min(d.startX, d.curX),
      y: Math.min(d.startY, d.curY),
      w: Math.abs(d.curX - d.startX),
      h: Math.abs(d.curY - d.startY),
    };
    if (box.w >= 0.015 && box.h >= 0.015) onAddBox(box);
  }

  const liveBox = $derived<NormBox | null>(
    dragging
      ? {
          x: Math.min(dragging.startX, dragging.curX),
          y: Math.min(dragging.startY, dragging.curY),
          w: Math.abs(dragging.curX - dragging.startX),
          h: Math.abs(dragging.curY - dragging.startY),
        }
      : null,
  );

  const visibleBoxes = $derived(liveBox ? [...boxes, liveBox] : boxes);
</script>

<div class="dr-canvas-outer">
  <div
    class="dr-canvas-stage"
    role="application"
    aria-label="Drag on screenshot to highlight a region"
    onpointerdown={onDown}
    onpointermove={onMove}
    onpointerup={onUp}
    onpointercancel={() => (dragging = null)}
  >
    <img
      bind:this={imgEl}
      src={previewUrl}
      alt="Attached screenshot"
      draggable="false"
      class="dr-canvas-img"
      style="max-height: {maxHeightPx}px;"
    />
    {#if visibleBoxes.length > 0}
      <svg class="dr-canvas-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path
          fill-rule="evenodd"
          fill={mode === "crop" ? "rgba(0, 0, 0, 0.58)" : "rgba(0, 0, 0, 0.38)"}
          d={`M0 0H100V100H0Z ${visibleBoxes.map((b) => `M${String(b.x * 100)} ${String(b.y * 100)}h${String(b.w * 100)}v${String(b.h * 100)}h${String(-b.w * 100)}Z`).join(" ")}`}
        />
        {#each visibleBoxes as b, idx (idx)}
          <rect
            x={b.x * 100}
            y={b.y * 100}
            width={b.w * 100}
            height={b.h * 100}
            fill="none"
            stroke="#fbbf24"
            stroke-width="2"
            vector-effect="non-scaling-stroke"
          />
        {/each}
      </svg>
    {/if}
  </div>
</div>

<style>
  .dr-canvas-outer {
    display: flex;
    justify-content: center;
    background: #141416;
    border-radius: 6px;
    overflow: hidden;
  }
  .dr-canvas-stage {
    position: relative;
    display: inline-block;
    cursor: crosshair;
    user-select: none;
    touch-action: none;
    line-height: 0;
  }
  .dr-canvas-img {
    display: block;
    max-width: 100%;
    height: auto;
    pointer-events: none;
  }
  .dr-canvas-svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
</style>
