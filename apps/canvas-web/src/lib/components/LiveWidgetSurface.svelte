<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Check } from "@lucide/svelte";
  import { onMount } from "svelte";
  import { getCanvasHostConfig } from "#lib/host-config";
  import type { VisibleWidget } from "#lib/wasm/widget-types";

  interface Props {
    widget: VisibleWidget;
    onDone: () => void;
  }

  const p: Props = $props();
  const liveFrames = getCanvasHostConfig().liveFrames;
  let surfaceEl: HTMLDivElement | undefined = $state();

  function toFrameCoords(e: MouseEvent | WheelEvent): { x: number; y: number } {
    const rect = surfaceEl?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    const z = Math.max(0.01, p.widget.zoom);
    const frameW = p.widget.screen_width / z;
    const frameH = p.widget.screen_height / z;
    return {
      x: Math.round(((e.clientX - rect.left) / rect.width) * frameW),
      y: Math.round(((e.clientY - rect.top) / rect.height) * frameH),
    };
  }

  function buttonName(b: number): "left" | "middle" | "right" {
    return b === 2 ? "right" : b === 1 ? "middle" : "left";
  }

  function handleMouse(type: "mouseDown" | "mouseUp" | "mouseMove", e: MouseEvent): void {
    if (!liveFrames) return;
    if (type === "mouseDown") surfaceEl?.focus({ preventScroll: true });
    const pt = toFrameCoords(e);
    liveFrames.sendInput(p.widget.node_id, {
      type,
      x: pt.x,
      y: pt.y,
      button: buttonName(e.button),
      clickCount: Math.max(1, e.detail || 1),
    });
  }

  function handleWheel(e: WheelEvent): void {
    if (!liveFrames) return;
    e.preventDefault();
    const pt = toFrameCoords(e);
    liveFrames.sendInput(p.widget.node_id, {
      type: "mouseWheel",
      x: pt.x,
      y: pt.y,
      deltaX: -Math.round(e.deltaX),
      deltaY: -Math.round(e.deltaY),
    });
  }

  function handleKey(type: "keyDown" | "keyUp", e: KeyboardEvent): void {
    if (!liveFrames) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      p.onDone();
      return;
    }
    e.stopPropagation();
    liveFrames.sendInput(p.widget.node_id, { type, keyCode: e.key });
    if (type === "keyDown" && e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      liveFrames.sendInput(p.widget.node_id, { type: "char", keyCode: e.key });
    }
  }

  onMount(() => {
    surfaceEl?.focus({ preventScroll: true });
  });
</script>

<!-- Transparent event-forwarding surface: all pixels stay in WebGPU in exact scene z-order (under ink!). -->
<div class="pointer-events-auto relative h-full w-full overflow-hidden rounded-[inherit]">
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    bind:this={surfaceEl}
    data-live-widget-surface={p.widget.node_id}
    role="application"
    aria-label={p.widget.title ?? p.widget.bundle_id}
    tabindex="0"
    class="h-full w-full bg-transparent outline-none"
    onmousedown={(e) => handleMouse("mouseDown", e)}
    onmouseup={(e) => handleMouse("mouseUp", e)}
    onmousemove={(e) => handleMouse("mouseMove", e)}
    onwheel={handleWheel}
    onkeydown={(e) => handleKey("keyDown", e)}
    onkeyup={(e) => handleKey("keyUp", e)}
  ></div>

  <button
    type="button"
    data-widget-done
    onclick={() => p.onDone()}
    class="absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-1 rounded-md border border-border bg-surface/90 px-2 py-0.5 text-2xs font-medium text-foreground shadow-xs backdrop-blur-xs hover:bg-accent"
  >
    <Check class="size-3" />
    <Copy id="widget.done" />
  </button>
</div>
