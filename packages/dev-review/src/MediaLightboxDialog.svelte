<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    open: boolean;
    ariaLabel: string;
    onClose: () => void;
    onKeyDown?: ((e: KeyboardEvent) => void) | undefined;
    header: Snippet;
    children: Snippet;
  }

  const { open, ariaLabel, onClose, onKeyDown, header, children }: Props = $props();
  let dialogEl: HTMLDialogElement | undefined = $state();

  // invariant-ignore: no-unreasoned-effect -- syncs native <dialog> top-layer showModal()/close() with open prop
  $effect(() => {
    const el = dialogEl;
    if (!open || !el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  });
</script>

{#if open}
  <dialog
    bind:this={dialogEl}
    data-dev-overlay="true"
    data-form-dialog="true"
    aria-label={ariaLabel}
    class="fixed inset-0 m-0 size-full max-h-none max-w-none border-0 bg-transparent p-6 outline-none open:grid open:place-items-center backdrop:bg-black/75 backdrop:backdrop-blur-xs"
    oncancel={(e) => {
      e.preventDefault();
      onClose();
    }}
    onclose={onClose}
    onpointerdown={(e) => {
      if (e.target === dialogEl) onClose();
    }}
    onkeydown={(e) => {
      e.stopPropagation();
      onKeyDown?.(e);
    }}
  >
    <div
      class="flex max-w-[min(92vw,1100px)] flex-col gap-2.5 rounded-popover border border-border bg-popover p-3 font-sans text-popover-foreground shadow-2xl"
    >
      <div class="flex items-center justify-between gap-2 text-xs">
        {@render header()}
      </div>
      {@render children()}
    </div>
  </dialog>
{/if}
