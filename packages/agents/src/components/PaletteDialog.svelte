<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  import { FloatingSurface, cn, watch } from "@context/ui";
  import { revealElement } from "../keys/reveal";

  const {
    selectedIndex,
    backdropClass = "bg-background/50 pt-[18vh]",
    surfaceClass = "max-h-[60vh] w-[min(34rem,92vw)]",
    headerClass = "h-9 gap-2",
    listRole = "listbox",
    surfaceRole,
    surfaceAriaLabel,
    onDialogEl,
    onClose,
    header,
    children,
    footer,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    selectedIndex: number;
    backdropClass?: string | undefined;
    surfaceClass?: string | undefined;
    headerClass?: string | undefined;
    listRole?: string | undefined;
    surfaceRole?: string | undefined;
    surfaceAriaLabel?: string | undefined;
    onDialogEl?: ((el: HTMLElement | undefined) => void) | undefined;
    onClose: () => void;
    header: Snippet;
    children: Snippet;
    footer: Snippet;
  } = $props();

  let dialogEl: HTMLElement | undefined = $state();
  let listEl: HTMLElement | undefined = $state();

  watch(
    () => dialogEl,
    (el) => onDialogEl?.(el),
  );

  watch(
    () => selectedIndex,
    (idx) => {
      if (listEl) revealElement(listEl, listEl.querySelector<HTMLElement>(`[data-index="${String(idx)}"]`), 6);
    },
  );
</script>

<div
  bind:this={dialogEl}
  class={cn("fixed inset-0 z-50 flex justify-center outline-none", backdropClass)}
  onpointerdown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}
  {...rest}
>
  <FloatingSurface
    kind="palette"
    role={surfaceRole}
    aria-label={surfaceAriaLabel}
    class={cn("flex h-fit flex-col", surfaceClass)}
  >
    <div class={cn("flex shrink-0 items-center border-b border-pod-border px-3", headerClass)}>
      {@render header()}
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto p-1" role={listRole} bind:this={listEl}>
      {@render children()}
    </div>
    <div class="flex h-7 shrink-0 items-center gap-3 border-t border-pod-border px-3 text-3xs text-muted-foreground">
      {@render footer()}
    </div>
  </FloatingSurface>
</div>
