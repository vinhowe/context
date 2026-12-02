<script lang="ts">
  import { Copy } from "@context/dev-review";
  import type { VimSubMode } from "#lib/live-preview";

  interface Props {
    mode: VimSubMode;
  }

  const { mode }: Props = $props();

  const isVisual = $derived(mode === "visual" || mode === "visual-line" || mode === "visual-block");

  const boxClass = $derived(
    mode === "insert" || mode === "replace"
      ? "surface-pod-active border-transparent"
      : isVisual
        ? "surface-pod border-foreground/30 text-foreground"
        : "surface-pod text-foreground",
  );
</script>

<div
  role="status"
  aria-live="polite"
  aria-atomic="true"
  data-vim-mode={mode}
  class="pointer-events-none select-none md:absolute md:bottom-[max(1.25rem,env(safe-area-inset-bottom))] md:left-[max(1rem,env(safe-area-inset-left))] md:z-20 [@media(max-height:520px)]:md:bottom-[max(0.625rem,env(safe-area-inset-bottom))]"
>
  <span
    class="ui-trim inline-flex h-6 items-center rounded-pod-control border px-2 text-2xs leading-none font-semibold uppercase tracking-wider whitespace-nowrap transition-colors {boxClass}"
  >
    <span><Copy id="status.vim_mode" variant={mode} /></span>
  </span>
</div>
