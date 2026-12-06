<script lang="ts">
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";
  import type { NormBox, ShotMode } from "./shot-annotate.ts";

  interface Props {
    previewUrl: string;
    boxes: readonly NormBox[];
    mode: ShotMode;
    maxHeightPx: number;
    onAddBox: (box: NormBox) => void;
  }

  const { previewUrl, boxes, mode, maxHeightPx, onAddBox }: Props = $props();
  const copyStore = getCopyStore();
  const canvasLabel = $derived(copyText(copyStore, "dev.shot.canvas_label").text);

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

<div class="flex justify-center overflow-hidden rounded-control bg-muted">
  <div
    class="relative inline-block cursor-crosshair select-none touch-none leading-none"
    role="application"
    aria-label={canvasLabel}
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
      class="pointer-events-none block h-auto max-w-full"
      style="max-height: {maxHeightPx}px;"
    />
    {#if visibleBoxes.length > 0}
      <svg
        class="pointer-events-none absolute inset-0 size-full"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path
          fill-rule="evenodd"
          class={mode === "crop" ? "fill-black/58" : "fill-black/38"}
          d={`M0 0H100V100H0Z ${visibleBoxes.map((b) => `M${String(b.x * 100)} ${String(b.y * 100)}h${String(b.w * 100)}v${String(b.h * 100)}h${String(-b.w * 100)}Z`).join(" ")}`}
        />
        {#each visibleBoxes as b, idx (idx)}
          <rect
            x={b.x * 100}
            y={b.y * 100}
            width={b.w * 100}
            height={b.h * 100}
            class="fill-none stroke-warning"
            stroke-width="2"
            vector-effect="non-scaling-stroke"
          />
        {/each}
      </svg>
    {/if}
  </div>
</div>
