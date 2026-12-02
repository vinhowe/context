<script lang="ts">
  import { Icon } from "@context/ui";
  import { onMount } from "svelte";
  import { Logo3DRenderer } from "#lib/gpu/logo-3d-renderer";

  interface Props {
    /** Visual diameter of the unboxed 3D logo in CSS px (default 22). */
    size?: number;
    /** Optional explicit theme override for preview galleries. */
    forceTheme?: "dark" | "light";
    class?: string;
  }

  const { size = 22, forceTheme, class: className = "" }: Props = $props();

  let canvasEl: HTMLCanvasElement | undefined = $state();
  let webgpuReady = $state(false);
  // Pad the WebGPU viewport slightly so the outer shadow and 3D tube rim never clip
  const boxSize = $derived(Math.round(size * 1.28));

  onMount(() => {
    let cancelled = false;
    let renderer: Logo3DRenderer | null = null;
    if (canvasEl) {
      void Logo3DRenderer.create({ canvas: canvasEl, ...(forceTheme ? { forceTheme } : {}) })
        .then((inst) => {
          if (cancelled) {
            inst?.dispose();
            return;
          }
          if (inst) {
            renderer = inst;
            webgpuReady = true;
          }
        })
        .catch(() => {
          webgpuReady = false;
        });
    }
    return () => {
      cancelled = true;
      renderer?.dispose();
    };
  });
</script>

<span
  data-context-logo
  class="relative inline-flex shrink-0 items-center justify-center {className}"
  style:width="{size}px"
  style:height="{size}px"
  aria-hidden="true"
>
  <canvas bind:this={canvasEl} class="pointer-events-none absolute" style:width="{boxSize}px" style:height="{boxSize}px"
  ></canvas>
  {#if !webgpuReady}
    <Icon name="layers" class="size-3.5 text-foreground" />
  {/if}
</span>
