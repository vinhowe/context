<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { ArrowBigUp, Command, Option } from "@lucide/svelte";
  import { onDestroy, type Snippet } from "svelte";
  import { canvasTooltipGroup } from "#lib/canvas-tooltip-state";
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

  const unsubscribe = canvasTooltipGroup.subscribe((activeId) => {
    isOpen = !disabled && activeId === tooltipId;
  });

  $effect(() => {
    if (disabled) canvasTooltipGroup.dismiss(tooltipId);
  });

  onDestroy(() => {
    canvasTooltipGroup.dismiss(tooltipId);
    unsubscribe();
  });

  const keys = $derived(shortcut ? parseShortcutKeys(shortcut) : []);

  const positionClass = $derived.by(() => {
    const vertical = side === "top" ? "bottom-full mb-2" : "top-full mt-2";
    const horizontal = align === "start" ? "left-0" : align === "end" ? "right-0" : "left-1/2 -translate-x-1/2";
    return `${vertical} ${horizontal}`;
  });

  const caretClass = $derived.by(() => {
    const vertical = side === "top" ? "-bottom-[3px]" : "-top-[3px]";
    const horizontal = align === "start" ? "left-3" : align === "end" ? "right-3" : "left-1/2 -translate-x-1/2";
    return `${vertical} ${horizontal}`;
  });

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
      id={tooltipId}
      role="tooltip"
      data-canvas-tooltip
      data-side={side}
      class="ui-trim pointer-events-none absolute z-50 inline-flex min-h-[26px] items-center gap-1.5 whitespace-nowrap rounded-control bg-foreground px-2 py-1 text-xs leading-none font-medium text-background shadow-md select-none {positionClass}"
    >
      <span aria-hidden="true" class="absolute size-1.5 rotate-45 bg-foreground {caretClass}"></span>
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
