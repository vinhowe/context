<script lang="ts">
  import type { Snippet } from "svelte";
  import { clampPopoverAboveAnchor, getCanvasContainerBounds } from "#lib/canvas-viewport-bounds";
  import { topLayerPopover } from "#lib/top-layer-popover";

  interface Props {
    open: boolean;
    anchorEl: HTMLElement | null;
    ariaLabel: string;
    halfWidth?: number;
    dataAttr?: string;
    class?: string;
    onDismiss: (reason: "outside" | "escape") => void;
    children: Snippet;
  }

  const {
    open,
    anchorEl,
    ariaLabel,
    halfWidth = 104,
    dataAttr,
    class: className = "",
    onDismiss,
    children,
  }: Props = $props();

  let popoverEl = $state<HTMLDivElement | null>(null);
  let pos = $state<{ left: number; bottom: number } | null>(null);

  function updatePos(): void {
    if (!anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const bounds = getCanvasContainerBounds(anchorEl);
    pos = clampPopoverAboveAnchor(rect, bounds, halfWidth);
  }

  // invariant-ignore: no-unreasoned-effect -- subscribes to outside pointerdown, Escape, and resize listeners while top-layer popover is open
  $effect(() => {
    if (!open) {
      pos = null;
      return;
    }
    updatePos();
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (anchorEl?.contains(target) || popoverEl?.contains(target)) return;
      onDismiss("outside");
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onDismiss("escape");
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", updatePos, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", updatePos);
    };
  });
</script>

{#if open}
  <div
    bind:this={popoverEl}
    use:topLayerPopover={open}
    popover="manual"
    role="group"
    aria-label={ariaLabel}
    data-editor-companion=""
    data-top-layer-popover={dataAttr ?? ""}
    style:left={pos ? `${pos.left}px` : undefined}
    style:bottom={pos ? `${pos.bottom}px` : undefined}
    style:visibility={pos ? "visible" : "hidden"}
    class="top-layer-popover pointer-events-auto -translate-x-1/2 flex-col rounded-panel border border-border bg-surface/95 p-1 shadow-md backdrop-blur {className}"
  >
    {@render children()}
  </div>
{/if}

<style>
  .top-layer-popover {
    position: fixed;
    inset: auto;
    margin: 0;
  }

  .top-layer-popover:popover-open {
    display: flex;
  }
</style>
