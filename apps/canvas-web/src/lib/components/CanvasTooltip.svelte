<script lang="ts">
  import { Icon } from "@context/ui";
  import { Copy } from "@context/dev-review";
  import { onDestroy, type Snippet } from "svelte";
  import { canvasTooltipGroup, computeTooltipPlacement, type TooltipPlacementResult } from "#lib/canvas-tooltip-state";
  import { getCanvasContainerBounds } from "#lib/canvas-viewport-bounds";
  import { parseShortcutKeys } from "#lib/shortcut-keys";
  import { topLayerPopover } from "#lib/top-layer-popover";

  interface Props {
    label?: string;
    copyId?: string;
    shortcut?: string;
    side?: "top" | "bottom";
    align?: "center" | "start" | "end";
    disabled?: boolean;
    toggleOnClick?: boolean;
    tooltipClass?: string;
    content?: Snippet;
    children: Snippet;
  }

  const {
    label,
    copyId,
    shortcut,
    side = "top",
    align = "center",
    disabled = false,
    toggleOnClick = false,
    tooltipClass,
    content,
    children,
  }: Props = $props();

  const tooltipId = $props.id();
  const anchorName = `--canvas-tt-${tooltipId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  let isOpen = $state(false);
  let triggerEl: HTMLDivElement | undefined = $state();
  let tooltipEl: HTMLDivElement | undefined = $state();
  let placement = $state<TooltipPlacementResult | null>(null);

  function supportsCssAnchorPositioning(): boolean {
    return (
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("anchor-name", "--a") &&
      CSS.supports("position-area", "top")
    );
  }

  const useCssAnchor = supportsCssAnchorPositioning();

  const unsubscribe = canvasTooltipGroup.subscribe((activeId) => {
    isOpen = !disabled && activeId === tooltipId;
  });

  function updatePlacement(): void {
    if (!triggerEl || useCssAnchor) return;
    const rect = triggerEl.getBoundingClientRect();
    const bounds = getCanvasContainerBounds(triggerEl);
    const tipWidth = tooltipEl?.offsetWidth ?? 0;
    placement = computeTooltipPlacement({
      anchor: rect,
      tooltipWidth: tipWidth,
      viewportWidth: bounds.right,
      viewportHeight: bounds.bottom,
      side,
      align,
    });
  }

  $effect(() => {
    if (disabled) canvasTooltipGroup.dismiss(tooltipId);
  });

  $effect(() => {
    if (!isOpen) {
      placement = null;
      return;
    }
    if (!useCssAnchor) updatePlacement();
    const onDismiss = (): void => canvasTooltipGroup.dismiss(tooltipId);
    const onOutsidePointerDown = (e: PointerEvent): void => {
      if (triggerEl && e.target instanceof Node && !triggerEl.contains(e.target)) {
        canvasTooltipGroup.dismiss(tooltipId);
      }
    };
    window.addEventListener("scroll", onDismiss, { capture: true, passive: true });
    if (toggleOnClick) window.addEventListener("pointerdown", onOutsidePointerDown, { capture: true, passive: true });
    if (!useCssAnchor) window.addEventListener("resize", updatePlacement, { passive: true });
    return () => {
      window.removeEventListener("scroll", onDismiss, true);
      if (toggleOnClick) window.removeEventListener("pointerdown", onOutsidePointerDown, true);
      if (!useCssAnchor) window.removeEventListener("resize", updatePlacement);
    };
  });

  function observeTriggerClick(
    node: HTMLElement,
    enabled: boolean,
  ): { update: (next: boolean) => void; destroy: () => void } {
    let active = enabled;
    const onClick = (): void => {
      if (!active || disabled) return;
      if (isOpen) {
        canvasTooltipGroup.dismiss(tooltipId);
      } else {
        canvasTooltipGroup.openImmediate(tooltipId);
      }
    };
    node.addEventListener("click", onClick);
    return {
      update(next: boolean) {
        active = next;
      },
      destroy() {
        node.removeEventListener("click", onClick);
      },
    };
  }

  onDestroy(() => {
    canvasTooltipGroup.dismiss(tooltipId);
    unsubscribe();
  });

  const keys = $derived(shortcut ? parseShortcutKeys(shortcut) : []);

  const caretVerticalClass = $derived(side === "top" ? "-bottom-[3px]" : "-top-[3px]");

  function handlePointerEnter(e: PointerEvent): void {
    if (disabled || e.pointerType === "touch") return;
    canvasTooltipGroup.enter(tooltipId);
  }

  function handlePointerLeave(): void {
    canvasTooltipGroup.leave(tooltipId);
  }

  function handlePointerDown(): void {
    if (!toggleOnClick) {
      canvasTooltipGroup.dismiss(tooltipId);
    }
  }

  function handleFocusIn(e: FocusEvent): void {
    if (disabled) return;
    const target = e.target;
    if (target instanceof HTMLElement && target.matches(":focus-visible")) {
      canvasTooltipGroup.openImmediate(tooltipId);
    }
  }

  function handleFocusOut(): void {
    canvasTooltipGroup.dismiss(tooltipId);
  }

  function handleKeyDown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      canvasTooltipGroup.dismiss(tooltipId);
    }
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions (wrapper observes hover and focus on its child trigger to show or dismiss the tooltip) -->
<div
  bind:this={triggerEl}
  use:observeTriggerClick={toggleOnClick}
  style:anchor-name={anchorName}
  class="relative inline-flex shrink-0"
  onpointerenter={handlePointerEnter}
  onpointerleave={handlePointerLeave}
  onpointerdown={handlePointerDown}
  onfocusin={handleFocusIn}
  onfocusout={handleFocusOut}
  onkeydown={handleKeyDown}
>
  {@render children()}
  {#if isOpen}
    <div
      bind:this={tooltipEl}
      use:topLayerPopover={isOpen}
      popover="manual"
      id={tooltipId}
      role="tooltip"
      data-canvas-tooltip
      data-side={side}
      data-align={align}
      style:position-anchor={anchorName}
      style:left={!useCssAnchor && placement ? `${placement.left}px` : undefined}
      style:top={!useCssAnchor && placement?.top !== null && placement?.top !== undefined
        ? `${placement.top}px`
        : undefined}
      style:bottom={!useCssAnchor && placement?.bottom !== null && placement?.bottom !== undefined
        ? `${placement.bottom}px`
        : undefined}
      style:visibility={!useCssAnchor ? (placement && tooltipEl ? "visible" : "hidden") : undefined}
      class="canvas-tooltip surface-pod-inverted pointer-events-none whitespace-nowrap rounded-pod-control px-2.5 text-xs leading-none font-medium select-none {tooltipClass ??
        'ui-trim min-h-[26px] items-center gap-1.5 py-1'}"
    >
      <span
        aria-hidden="true"
        style:left={!useCssAnchor && placement ? `${placement.caretLeft}px` : undefined}
        class="canvas-tooltip-caret absolute size-1.5 -translate-x-1/2 rotate-45 bg-pod-inverted {caretVerticalClass}"
      ></span>
      {#if content}
        {@render content()}
      {:else}
        {#if copyId}
          <Copy id={copyId} />
        {:else if label}
          <span>{label}</span>
        {/if}
        {#if keys.length > 0}
          <span data-tooltip-shortcut class="inline-flex shrink-0 items-center gap-0.5">
            {#each keys as key, i (`${key}-${i}`)}
              <kbd
                class="ui-trim inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-sm border border-background/20 bg-background/15 px-1 font-sans text-[10px] leading-none font-medium text-background/95 [&_svg]:size-2.5"
              >
                {#if key === "⌘"}
                  <Icon name="command" aria-hidden="true" />
                  <span class="sr-only">Command</span>
                {:else if key === "⇧"}
                  <Icon name="shift" aria-hidden="true" />
                  <span class="sr-only">Shift</span>
                {:else if key === "⌥"}
                  <Icon name="option" aria-hidden="true" />
                  <span class="sr-only">Option</span>
                {:else}
                  <span>{key}</span>
                {/if}
              </kbd>
            {/each}
          </span>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .canvas-tooltip {
    position: fixed;
    inset: auto;
    margin: 0;
    border: 0;
    overflow: visible;
    opacity: 1;
    transform: translateY(0);
    transition:
      opacity 120ms ease,
      transform 120ms ease;
  }

  .canvas-tooltip:popover-open {
    display: inline-flex;
  }

  .canvas-tooltip-caret {
    left: 50%;
  }

  .canvas-tooltip[data-align="start"] .canvas-tooltip-caret {
    left: 14px;
  }

  .canvas-tooltip[data-align="end"] .canvas-tooltip-caret {
    left: calc(100% - 14px);
  }

  @supports (anchor-name: --a) and (position-area: top) {
    .canvas-tooltip {
      position-try-fallbacks: flip-block, flip-inline;
    }

    .canvas-tooltip[data-side="top"] {
      margin-bottom: 8px;
    }

    .canvas-tooltip[data-side="bottom"] {
      margin-top: 8px;
    }

    .canvas-tooltip[data-side="top"][data-align="center"] {
      position-area: top span-all;
    }

    .canvas-tooltip[data-side="top"][data-align="start"] {
      position-area: top span-right;
    }

    .canvas-tooltip[data-side="top"][data-align="end"] {
      position-area: top span-left;
    }

    .canvas-tooltip[data-side="bottom"][data-align="center"] {
      position-area: bottom span-all;
    }

    .canvas-tooltip[data-side="bottom"][data-align="start"] {
      position-area: bottom span-right;
    }

    .canvas-tooltip[data-side="bottom"][data-align="end"] {
      position-area: bottom span-left;
    }
  }

  @starting-style {
    .canvas-tooltip[data-side="top"]:popover-open {
      opacity: 0;
      transform: translateY(2px);
    }

    .canvas-tooltip[data-side="bottom"]:popover-open {
      opacity: 0;
      transform: translateY(-2px);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .canvas-tooltip {
      transition: none;
    }
  }
</style>
