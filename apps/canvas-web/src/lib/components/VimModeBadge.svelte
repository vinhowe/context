<script lang="ts">
  import { Copy } from "@context/dev-review";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import type { VimSubMode } from "#lib/live-preview";

  interface Props {
    mode: VimSubMode;
  }

  const { mode }: Props = $props();

  const isVisual = $derived(mode === "visual" || mode === "visual-line" || mode === "visual-block");

  const chipClass = $derived(
    mode === "insert" || mode === "replace"
      ? "bg-primary text-primary-foreground"
      : isVisual
        ? "bg-foreground/15 text-foreground ring-1 ring-inset ring-foreground/35"
        : "bg-muted text-foreground",
  );
</script>

<div
  role="status"
  aria-live="polite"
  aria-atomic="true"
  data-vim-mode={mode}
  class="pointer-events-none select-none md:absolute md:bottom-[max(1.25rem,env(safe-area-inset-bottom))] md:left-[max(1rem,env(safe-area-inset-left))] md:z-20 [@media(max-height:520px)]:md:bottom-[max(0.625rem,env(safe-area-inset-bottom))]"
>
  <FloatingBar class="pointer-events-none">
    <span
      class="ui-trim inline-flex h-7 items-center gap-1.5 rounded-control px-2.5 text-[11px] leading-none font-semibold uppercase tracking-[0.06em] whitespace-nowrap transition-colors {chipClass}"
    >
      {#if mode === "insert"}
        <span aria-hidden="true" class="h-3 w-0.5 shrink-0 rounded-full bg-primary-foreground"></span>
      {:else if mode === "replace"}
        <span aria-hidden="true" class="mb-0.5 h-0.5 w-2 shrink-0 self-end rounded-full bg-primary-foreground"></span>
      {:else if isVisual}
        <span aria-hidden="true" class="h-3 w-2 shrink-0 rounded-[2px] border border-foreground/75 bg-foreground/20"
        ></span>
      {:else}
        <span aria-hidden="true" class="h-3 w-1.5 shrink-0 rounded-[1px] bg-foreground/75"></span>
      {/if}
      <span><Copy id="status.vim_mode" variant={mode} /></span>
    </span>
  </FloatingBar>
</div>
