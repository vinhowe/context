<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { ArrowBigUp, Command, Option } from "@lucide/svelte";
  import { onDestroy, type Snippet } from "svelte";
  import { canvasTooltipGroup, computeTooltipPlacement, type TooltipPlacementResult } from "#lib/canvas-tooltip-state";
  import { parseShortcutKeys } from "#lib/shortcut-keys";

  interface Props {
    label?: string;
    copyId?: string;
    shortcut?: string;
    side?: "top" | "bottom";
    align?: "center" | "start" | "end";
    disabled?: boolean;
    children: Snippet;
  }

  const { label, copyId, shortcut, side = "top", align = "center", disabled = false, children }: Props = $props();

  const tooltipId = $props.id();
  let isOpen = $state(false);
  let triggerEl: HTMLDivElement | undefined = $state();
  let tooltipEl: HTMLDivElement | undefined = $state();
  let placement = $state<TooltipPlacementResult | null>(null);

  const unsubscribe = canvasTooltipGroup.subscribe((activeId) => {
    isOpen = !disabled && activeId === tooltipId;
  });

  function updatePlacement(): void {
    if (!triggerEl) return;
    const rect = triggerEl.getBoundingClientRect();
    const tipWidth = tooltipEl?.offsetWidth ?? 0;
    placement = computeTooltipPlacement({
      anchor: rect,
      tooltipWidth: tipWidth,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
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
    updatePlacement();
    const onDismiss = (): void => canvasTooltipGroup.dismiss(tooltipId);
    window.addEventListener("scroll", onDismiss, { capture: true, passive: true });
    window.addEventListener("resize", updatePlacement, { passive: true });
    return () => {
      window.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("resize", updatePlacement);
    };
  });

  onDestroy(() => {
    canvasTooltipGroup.dismiss(tooltipId);
    unsubscribe();
  });

  const keys = $derived(shortcut ? parseShortcutKeys(shortcut) : []);

  const caretVerticalClass = $derived(side === "top" ? "-bottom-[3px]" : "-top-[3px]");

  function portal(node: HTMLElement): { destroy: () => void } {
    document.body.appendChild(node);
    return {
      destroy() {
        node.remove();
      },
    };
  }

  function handlePointerEnter(e: PointerEvent): void {
    if (disabled || e.pointerType === "touch") return;
    canvasTooltipGroup.enter(tooltipId);
  }

  function handlePointerLeave(): void {
    canvasTooltipGroup.leave(tooltipId);
  }

  function handlePointerDown(): void {
    canvasTooltipGroup.dismiss(tooltipId);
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

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={triggerEl}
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
      use:portal
      bind:this={tooltipEl}
      id={tooltipId}
      role="tooltip"
      data-canvas-tooltip
      data-side={side}
      style:left={placement ? `${placement.left}px` : undefined}
      style:top={placement?.top !== null && placement?.top !== undefined ? `${placement.top}px` : undefined}
      style:bottom={placement?.bottom !== null && placement?.bottom !== undefined ? `${placement.bottom}px` : undefined}
      style:visibility={placement && tooltipEl ? "visible" : "hidden"}
      class="ui-trim pointer-events-none fixed z-50 inline-flex min-h-[26px] items-center gap-1.5 whitespace-nowrap rounded-control bg-foreground px-2 py-1 text-xs leading-none font-medium text-background shadow-md select-none"
    >
      <span
        aria-hidden="true"
        style:left={placement ? `${placement.caretLeft}px` : "50%"}
        class="absolute size-1.5 -translate-x-1/2 rotate-45 bg-foreground {caretVerticalClass}"
      ></span>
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
                <Command aria-hidden="true" />
                <span class="sr-only">Command</span>
              {:else if key === "⇧"}
                <ArrowBigUp aria-hidden="true" />
                <span class="sr-only">Shift</span>
              {:else if key === "⌥"}
                <Option aria-hidden="true" />
                <span class="sr-only">Option</span>
              {:else}
                <span>{key}</span>
              {/if}
            </kbd>
          {/each}
        </span>
      {/if}
    </div>
  {/if}
</div>
