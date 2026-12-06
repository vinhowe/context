<script lang="ts">
  import { Icon } from "@context/ui";
  import { onMount } from "svelte";
  import { observeElementBackdrop } from "#lib/gpu/backdrop-luminance";
  import { Logo3DRenderer } from "#lib/gpu/logo-3d-renderer";

  interface Props {
    /** Visual diameter of the unboxed 3D logo in CSS px (default 42). */
    size?: number;
    /** Optional explicit theme override for preview galleries. */
    forceTheme?: "dark" | "light";
    class?: string;
  }

  const { size = 42, forceTheme, class: className = "" }: Props = $props();

  let hostEl: HTMLSpanElement | undefined = $state();
  let canvasEl: HTMLCanvasElement | undefined = $state();
  let webgpuReady = $state(false);
  // Pad the WebGPU viewport so 3D parallax tilt and soft cast shadow never clip.
  const boxSize = $derived(Math.round(size * 1.38));

  onMount(() => {
    let cancelled = false;
    let renderer: Logo3DRenderer | null = null;
    let latestLum: number | null = null;
    const unsubBackdrop = forceTheme
      ? () => undefined
      : observeElementBackdrop(hostEl, (lum) => {
          latestLum = lum;
          renderer?.setBackdropLuminance(lum);
        });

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
            if (latestLum !== null) inst.setBackdropLuminance(latestLum);
          }
        })
        .catch(() => {
          webgpuReady = false;
        });
    }
    return () => {
      cancelled = true;
      unsubBackdrop();
      renderer?.dispose();
    };
  });
</script>

<span
  bind:this={hostEl}
  data-context-logo
  class="pointer-events-auto relative inline-flex shrink-0 items-center justify-center {className}"
  style:width="{size}px"
  style:height="{size}px"
  aria-hidden="true"
>
  <canvas bind:this={canvasEl} class="pointer-events-none absolute" style:width="{boxSize}px" style:height="{boxSize}px"
  ></canvas>
  {#if !webgpuReady}
    <Icon name="context" class="size-8 text-foreground" strokeWidth={2.7} />
  {/if}
</span>
