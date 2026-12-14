<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { CanvasSessionController } from "#lib/canvas-session.svelte";
  import CanvasChrome from "#lib/components/CanvasChrome.svelte";
  import CanvasViewportLayers from "#lib/components/CanvasViewportLayers.svelte";
  import { type CanvasHostConfig, setCanvasHostConfig } from "#lib/host-config";

  const {
    active = true,
    visible = true,
    hostConfig,
  }: {
    active?: boolean | undefined;
    visible?: boolean | undefined;
    hostConfig?: CanvasHostConfig | undefined;
  } = $props();
  setCanvasHostConfig(untrack(() => hostConfig));

  const session = new CanvasSessionController(
    untrack(() => active),
    untrack(() => visible),
  );
  let canvasEl: HTMLCanvasElement | undefined = $state();

  // invariant-ignore: no-unreasoned-effect -- syncs host focus state into external input/runtime controller
  $effect(() => {
    const isActive = active;
    untrack(() => session.setActive(isActive));
  });

  // invariant-ignore: no-unreasoned-effect -- syncs host visibility state into external WebGPU RAF loop and live-frame coordinator
  $effect(() => {
    const isVisible = visible;
    untrack(() => session.setVisible(isVisible));
  });

  onMount(() => (canvasEl ? session.mount(canvasEl) : undefined));
</script>

<div
  data-canvas-root
  data-canvas-shield={session.toolMode !== "select" ||
  session.spacePanning ||
  session.isDrawingInk ||
  session.bootSession.readOnly
    ? "active"
    : undefined}
  class="relative h-full w-full touch-manipulation overflow-clip bg-background text-foreground select-none"
>
  <canvas
    bind:this={canvasEl}
    class="relative block h-full w-full touch-none select-none [-webkit-touch-callout:none] [-webkit-user-select:none]"
    style:cursor={session.canvasCursor}
    {...session.widgetTap}
    ondblclick={session.handleDblClick}
    oncontextmenu={session.handleContextMenu}
  ></canvas>
  <CanvasViewportLayers {session} />
  <div data-canvas-chrome class="contents">
    <CanvasChrome {session} />
  </div>
</div>

<style>
  :global(
    [data-canvas-root][data-canvas-gesture="active"]
      :is([data-widget-drawable], [data-widget-sandbox], [data-canvas-embed], iframe)
  ),
  :global(
    [data-canvas-root][data-canvas-shield="active"]
      :is([data-widget-drawable], [data-widget-sandbox], [data-canvas-embed], iframe)
  ) {
    pointer-events: none !important;
  }
</style>
