<script lang="ts">
  import { CANVAS_Z } from "#lib/canvas-layers";
  import LiveFrameOverlay from "#lib/components/LiveFrameOverlay.svelte";
  import LiveWidgetSurface from "#lib/components/LiveWidgetSurface.svelte";
  import WidgetSandbox from "#lib/components/WidgetSandbox.svelte";
  import { getCanvasHostConfig } from "#lib/host-config";
  import { isLiveAppFrameWidget, type LiveAppFrameStatus } from "#lib/live-frames";
  import type { VisibleWidget } from "#lib/wasm/widget-types";

  interface Props {
    widgets: VisibleWidget[];
    activeWidget: VisibleWidget | null;
    sandboxNonce: number;
    readOnly: boolean;
    liveFrameStatuses?: ReadonlyMap<string, LiveAppFrameStatus> | undefined;
    onUpdateWidgetState?: ((nodeId: string, stateJson: string, summary?: string | null) => void) | undefined;
    onMessage: (nodeId: string, raw: unknown) => boolean;
    onTimeout: (nodeId: string) => void;
    onDone: () => void;
  }

  const p: Props = $props();
  const hasLiveWidgets = getCanvasHostConfig().liveFrames !== null;
</script>

<div class="pointer-events-none absolute inset-0 overflow-hidden" style:z-index={CANVAS_Z.widgets}>
  {#each p.widgets as widget (widget.node_id)}
    {@const isActive = !p.readOnly && p.activeWidget?.node_id === widget.node_id && widget.is_interacting}
    {#if isActive}
      {@const radiusPx = 12 * widget.zoom}
      <div
        data-widget-id={widget.node_id}
        class="absolute top-0 left-0 origin-center"
        style:width="{widget.screen_width}px"
        style:height="{widget.screen_height}px"
        style:border-radius="{radiusPx}px"
        style:transform="translate3d({widget.screen_x}px, {widget.screen_y}px, 0) rotate({widget.rotation_rad}rad)"
      >
        {#if isLiveAppFrameWidget(widget)}
          <LiveFrameOverlay
            {widget}
            status={p.liveFrameStatuses?.get(widget.node_id) ?? null}
            onUpdateState={(id, json, summary) => p.onUpdateWidgetState?.(id, json, summary)}
            onDone={p.onDone}
          />
        {:else if hasLiveWidgets}
          <LiveWidgetSurface {widget} onDone={p.onDone} />
        {:else}
          <WidgetSandbox
            {widget}
            nonce={p.sandboxNonce}
            onMessage={p.onMessage}
            onTimeout={p.onTimeout}
            onDone={p.onDone}
          />
        {/if}
      </div>
    {/if}
  {/each}
</div>
