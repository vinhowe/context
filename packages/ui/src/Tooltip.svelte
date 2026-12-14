<script lang="ts" module>
  import { tooltipGroup as sharedTooltipGroup } from "./tooltip-state.ts";

  /** Track real pointer movement so newly mounted elements under a parked cursor never open phantom tooltips. */
  let lastPointer: { x: number; y: number } | null = null;
  let pointerMoved = false;
  let trackingAttached = false;

  function samePoint(a: { x: number; y: number } | null, e: PointerEvent): boolean {
    return a !== null && Math.abs(e.clientX - a.x) < 1 && Math.abs(e.clientY - a.y) < 1;
  }

  function ensurePointerTracking(): void {
    if (trackingAttached || typeof window === "undefined") return;
    trackingAttached = true;
    window.addEventListener(
      "pointermove",
      (e: PointerEvent) => {
        if (!samePoint(lastPointer, e)) {
          lastPointer = { x: e.clientX, y: e.clientY };
          pointerMoved = true;
        }
      },
      { capture: true, passive: true },
    );
    window.addEventListener(
      "pointerdown",
      (e: PointerEvent) => {
        lastPointer = { x: e.clientX, y: e.clientY };
        pointerMoved = false;
      },
      { capture: true, passive: true },
    );
    window.addEventListener(
      "keydown",
      () => {
        pointerMoved = false;
        sharedTooltipGroup.dismiss();
      },
      { capture: true, passive: true },
    );
  }
</script>

<script lang="ts">
  import { onDestroy, type Snippet } from "svelte";
  import { afterFocusLoss } from "./focus.ts";
  import Icon from "./Icon.svelte";
  import { parseShortcutKeys } from "./shortcut-keys.ts";
  import {
    computeTooltipPlacement,
    resolveTooltipViewport,
    tooltipGroup,
    type TooltipPlacementResult,
  } from "./tooltip-state.ts";
  import { topLayerPopover } from "./top-layer-popover.ts";
  import { cn } from "./utils.ts";

  interface Props {
    label?: string;
    labelContent?: Snippet;
    shortcut?: string;
    side?: "top" | "bottom";
    align?: "center" | "start" | "end";
    disabled?: boolean;
    toggleOnClick?: boolean;
    class?: string;
    tooltipClass?: string;
    content?: Snippet;
    children: Snippet;
  }

  const {
    label,
    labelContent,
    shortcut,
    side = "top",
    align = "center",
    disabled = false,
    toggleOnClick = false,
    class: className = "",
    tooltipClass,
    content,
    children,
  }: Props = $props();

  const tooltipId = $props.id();
  ensurePointerTracking();
  let isOpen = $state(false);
  let triggerEl: HTMLDivElement | undefined = $state();
  let tooltipEl: HTMLDivElement | undefined = $state();
  let placement = $state<TooltipPlacementResult | null>(null);

  const unsubscribe = tooltipGroup.subscribe((activeId) => {
    isOpen = !disabled && activeId === tooltipId;
  });

  function updatePlacement(): void {
    if (!triggerEl) return;
    const rect = triggerEl.getBoundingClientRect();
    const bounds = resolveTooltipViewport(triggerEl);
    placement = computeTooltipPlacement({
      anchor: rect,
      tooltipWidth: tooltipEl?.offsetWidth ?? 0,
      tooltipHeight: tooltipEl?.offsetHeight ?? 0,
      viewportLeft: bounds.left,
      viewportTop: bounds.top,
      viewportWidth: bounds.right,
      viewportHeight: bounds.bottom,
      windowHeight: bounds.windowHeight,
      side,
      align,
    });
  }

  // invariant-ignore: no-unreasoned-effect -- syncs disabled prop to external shared tooltipGroup singleton
  $effect(() => {
    if (disabled) tooltipGroup.dismiss(tooltipId);
  });

  // invariant-ignore: no-unreasoned-effect -- measures top-layer tooltip geometry and registers dismiss/resize listeners while open
  $effect(() => {
    if (!isOpen) {
      placement = null;
      return;
    }
    updatePlacement();
    const onDismiss = (): void => tooltipGroup.dismiss(tooltipId);
    const onOutsidePointerDown = (e: PointerEvent): void => {
      if (triggerEl && e.target instanceof Node && !triggerEl.contains(e.target)) {
        tooltipGroup.dismiss(tooltipId);
      }
    };
    window.addEventListener("scroll", onDismiss, { capture: true, passive: true });
    if (!toggleOnClick) window.addEventListener("keydown", onDismiss, { capture: true, passive: true });
    if (toggleOnClick) window.addEventListener("pointerdown", onOutsidePointerDown, { capture: true, passive: true });
    window.addEventListener("resize", updatePlacement, { passive: true });
    return () => {
      window.removeEventListener("scroll", onDismiss, true);
      if (!toggleOnClick) window.removeEventListener("keydown", onDismiss, true);
      if (toggleOnClick) window.removeEventListener("pointerdown", onOutsidePointerDown, true);
      window.removeEventListener("resize", updatePlacement);
    };
  });

  function observeTriggerClick(
    node: HTMLElement,
    enabled: boolean,
  ): { update: (next: boolean) => void; destroy: () => void } {
    let attached = false;
    const onClick = (): void => {
      if (disabled) return;
      if (isOpen) tooltipGroup.dismiss(tooltipId);
      else tooltipGroup.openImmediate(tooltipId);
    };
    const sync = (next: boolean): void => {
      if (next === attached) return;
      attached = next;
      if (next) node.addEventListener("click", onClick);
      else node.removeEventListener("click", onClick);
    };
    sync(enabled);
    return {
      update: sync,
      destroy() {
        sync(false);
      },
    };
  }

  onDestroy(() => {
    tooltipGroup.dismiss(tooltipId);
    unsubscribe();
  });

  const keys = $derived(shortcut ? parseShortcutKeys(shortcut) : []);
  const resolvedSide = $derived(placement?.side ?? side);
  const caretVerticalClass = $derived(resolvedSide === "top" ? "-bottom-[3px]" : "-top-[3px]");

  function handlePointerOver(e: PointerEvent): void {
    if (e.relatedTarget instanceof Node && triggerEl?.contains(e.relatedTarget)) return;
    handlePointerEnter(e);
  }

  function handlePointerOut(e: PointerEvent): void {
    if (e.relatedTarget instanceof Node && triggerEl?.contains(e.relatedTarget)) return;
    handlePointerLeave();
  }

  function handlePointerEnter(e: PointerEvent): void {
    if (disabled || e.pointerType === "touch") return;
    if (lastPointer !== null && !pointerMoved) return;
    tooltipGroup.enter(tooltipId);
  }

  function handlePointerMove(e: PointerEvent): void {
    if (disabled || e.pointerType === "touch" || !pointerMoved) return;
    tooltipGroup.enter(tooltipId);
  }

  function handlePointerLeave(): void {
    tooltipGroup.leave(tooltipId);
  }

  function handlePointerDown(): void {
    if (!toggleOnClick) tooltipGroup.dismiss(tooltipId);
  }

  function handleFocusIn(e: FocusEvent): void {
    if (disabled) return;
    const target = e.target;
    if (target instanceof HTMLElement && target.matches(":focus-visible")) {
      tooltipGroup.openImmediate(tooltipId);
    }
  }

  function handleFocusOut(e: FocusEvent): void {
    afterFocusLoss(triggerEl, e, () => tooltipGroup.dismiss(tooltipId), { whenDisconnected: true });
  }

  function handleKeyDown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      tooltipGroup.dismiss(tooltipId);
    }
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions (wrapper observes hover and focus on its child trigger to show or dismiss the tooltip) -->
<div
  bind:this={triggerEl}
  use:observeTriggerClick={toggleOnClick}
  class={cn("relative inline-flex shrink-0", className)}
  onpointerover={handlePointerOver}
  onpointermove={handlePointerMove}
  onpointerout={handlePointerOut}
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
      data-side={resolvedSide}
      data-align={align}
      style:left={placement ? `${placement.left}px` : undefined}
      style:top={placement?.top !== null && placement?.top !== undefined ? `${placement.top}px` : undefined}
      style:bottom={placement?.bottom !== null && placement?.bottom !== undefined ? `${placement.bottom}px` : undefined}
      style:visibility={placement && tooltipEl ? "visible" : "hidden"}
      class={cn(
        "ctx-tooltip surface-pod-inverted pointer-events-none rounded-pod-control px-2.5 text-xs leading-none font-medium select-none",
        tooltipClass ?? "ui-trim min-h-6.5 items-center gap-1.5 py-1 whitespace-nowrap",
      )}
    >
      <span
        aria-hidden="true"
        style:left={placement ? `${placement.caretLeft}px` : undefined}
        class="ctx-tooltip-caret absolute size-1.5 -translate-x-1/2 rotate-45 bg-pod-inverted {caretVerticalClass}"
      ></span>
      {#if content}
        {@render content()}
      {:else}
        {#if labelContent}
          {@render labelContent()}
        {:else if label}
          <span>{label}</span>
        {/if}
        {#if keys.length > 0}
          <span data-tooltip-shortcut class="inline-flex shrink-0 items-center gap-0.5">
            {#each keys as key, i (`${key}-${i}`)}
              <kbd
                class="ui-trim inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-sm border border-background/20 bg-background/15 px-1 font-sans text-3xs leading-none font-medium text-background/95 [&_svg]:size-2.5"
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
                {:else if key === "↵"}
                  <Icon name="corner-down-left" aria-hidden="true" />
                  <span class="sr-only">Enter</span>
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
  .ctx-tooltip {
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

  .ctx-tooltip:popover-open {
    display: inline-flex;
  }

  .ctx-tooltip-caret {
    left: 50%;
  }

  @starting-style {
    .ctx-tooltip[data-side="top"]:popover-open {
      opacity: 0;
      transform: translateY(2px);
    }

    .ctx-tooltip[data-side="bottom"]:popover-open {
      opacity: 0;
      transform: translateY(-2px);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .ctx-tooltip {
      transition: none;
    }
  }
</style>
