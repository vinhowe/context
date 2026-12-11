<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, FloatingSurface, Icon } from "@context/ui";
  import type { Snippet } from "svelte";
  import type { HTMLDialogAttributes } from "svelte/elements";

  interface Props extends Omit<
    HTMLDialogAttributes,
    | "open"
    | "class"
    | "oncancel"
    | "onclose"
    | "onpointerdown"
    | "onkeydown"
    | "aria-label"
    | "aria-labelledby"
    | "aria-describedby"
  > {
    open: boolean;
    alert?: boolean;
    surfaceKind?: "dialog" | "palette";
    placement?: "top" | "palette" | "center";
    ariaLabel?: string | undefined;
    ariaLabelledby?: string | undefined;
    ariaDescribedby?: string | undefined;
    titleCopyId?: string | undefined;
    titleId?: string | undefined;
    subtitleCopyId?: string | undefined;
    closeLabel?: string | undefined;
    headerActions?: Snippet | undefined;
    headerMeta?: Snippet | undefined;
    surfaceClass?: string | undefined;
    onClose?: (() => void) | undefined;
    onCancel?: (() => void) | undefined;
    onKeyDown?: ((e: KeyboardEvent) => void) | undefined;
    children: Snippet;
  }

  const {
    open,
    alert = false,
    surfaceKind = "dialog",
    placement,
    ariaLabel,
    ariaLabelledby,
    ariaDescribedby,
    titleCopyId,
    titleId,
    subtitleCopyId,
    closeLabel,
    headerActions,
    headerMeta,
    surfaceClass,
    onClose,
    onCancel,
    onKeyDown,
    children,
    ...restProps
  }: Props = $props();

  let dialogEl: HTMLDialogElement | undefined = $state();

  export function focus(): void {
    dialogEl?.focus();
  }

  const resolvedPlacement = $derived(placement ?? (alert ? "center" : "top"));
  const dialogClass = $derived(
    resolvedPlacement === "center"
      ? "fixed inset-0 m-0 hidden h-full max-h-none w-full max-w-none items-center justify-center border-0 bg-transparent px-4 text-inherit open:flex backdrop:bg-background/90 backdrop:backdrop-blur-sm"
      : resolvedPlacement === "palette"
        ? "fixed inset-0 m-0 hidden h-full max-h-none w-full max-w-none items-start justify-center overflow-hidden border-0 bg-transparent px-3 pt-[max(1rem,min(3.5rem,12dvh),env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-inherit outline-none open:flex sm:px-4 backdrop:bg-background/55 backdrop:backdrop-blur-[2px]"
        : "fixed inset-0 m-0 hidden h-full max-h-none w-full max-w-none items-start justify-center overflow-hidden border-0 bg-transparent px-3 pt-[max(1rem,min(2.5rem,8dvh),env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-inherit outline-none open:flex sm:px-4 backdrop:bg-background/55 backdrop:backdrop-blur-[2px]",
  );
  const resolvedSurfaceClass = $derived(
    surfaceClass ?? (alert ? "w-full max-w-sm" : "flex max-h-full w-full max-w-md flex-col gap-3 overflow-y-auto"),
  );

  // invariant-ignore: no-unreasoned-effect -- syncs native <dialog> top-layer modal state with the open prop
  $effect(() => {
    const el = dialogEl;
    if (!open || !el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  });

  function handleCancel(e: Event): void {
    e.preventDefault();
    if (alert) return;
    if (onCancel) onCancel();
    else onClose?.();
  }

  function handleNativeClose(): void {
    if (!alert && open) onClose?.();
  }

  function handleBackdropPointerDown(e: PointerEvent): void {
    if (!alert && e.target === dialogEl) onClose?.();
  }

  function handleKeyDown(e: KeyboardEvent): void {
    e.stopPropagation();
    onKeyDown?.(e);
  }
</script>

{#if open}
  <dialog
    bind:this={dialogEl}
    role={alert ? "alertdialog" : undefined}
    aria-label={ariaLabel}
    aria-labelledby={ariaLabelledby}
    aria-describedby={ariaDescribedby}
    class={dialogClass}
    oncancel={handleCancel}
    onclose={handleNativeClose}
    onpointerdown={handleBackdropPointerDown}
    onkeydown={handleKeyDown}
    {...restProps}
  >
    <FloatingSurface kind={surfaceKind} class={resolvedSurfaceClass}>
      {#if titleCopyId}
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div class="min-w-0">
            <h2 id={titleId} class="text-sm font-semibold text-foreground"><Copy id={titleCopyId} /></h2>
            {#if subtitleCopyId}
              <p class="mt-0.5 text-xs text-muted-foreground"><Copy id={subtitleCopyId} /></p>
            {/if}
            {@render headerMeta?.()}
          </div>
          {#if headerActions !== undefined || (!alert && onClose !== undefined)}
            <div class="flex items-center gap-1">
              {@render headerActions?.()}
              {#if !alert && onClose}
                <Button size="icon" variant="ghost" aria-label={closeLabel ?? "Close"} onclick={onClose}>
                  <Icon name="x" class="size-3.5" />
                </Button>
              {/if}
            </div>
          {/if}
        </div>
      {/if}
      {@render children()}
    </FloatingSurface>
  </dialog>
{/if}
