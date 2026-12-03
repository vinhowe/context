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
  class="pointer-events-none select-none md:absolute md:bottom-[max(4rem,calc(env(safe-area-inset-bottom)+3rem))] md:left-[max(1rem,env(safe-area-inset-left))] md:z-20 [@media(max-height:520px)]:md:bottom-[max(3.5rem,calc(env(safe-area-inset-bottom)+3rem))]"
>
  <span
    class="ui-trim inline-flex h-6 items-center rounded-pod-control border px-2 text-2xs leading-none font-semibold uppercase tracking-wider whitespace-nowrap transition-colors {boxClass}"
  >
    <span><Copy id="status.vim_mode" variant={mode} /></span>
  </span>
</div>
