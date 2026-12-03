<script lang="ts">
  import { CANVAS_Z } from "#lib/canvas-layers";
  import type { LiveHtmlInCanvasHost } from "#lib/canvas-widget-bindings";
  import LiveFrameOverlay from "#lib/components/LiveFrameOverlay.svelte";
  import WidgetSandbox from "#lib/components/WidgetSandbox.svelte";
  import { isLiveAppFrameWidget, type LiveAppFrameStatus } from "#lib/live-frames";
  import type { VisibleWidget } from "#lib/wasm/widget-types";
  import type { WidgetPointerPayload, WidgetWheelPayload } from "#lib/widget-live-budget";

  interface Props {
    widgets: VisibleWidget[];
    activeWidget: VisibleWidget | null;
    liveIds: ReadonlySet<string>;
    resetNonce: number;
    readOnly: boolean;
    widgetsInteractive: boolean;
    cameraMoving?: boolean | undefined;
    yielded?: boolean | undefined;
    liveHtmlInCanvas?: boolean | undefined;
    liveCanvasHost?: LiveHtmlInCanvasHost | undefined;
    onWidgetWheel?: ((widget: VisibleWidget, wheel: WidgetWheelPayload) => void) | undefined;
    onWidgetPointer?: ((widget: VisibleWidget, pt: WidgetPointerPayload) => void) | undefined;
    liveFrameStatuses?: ReadonlyMap<string, LiveAppFrameStatus> | undefined;
    onUpdateWidgetState?: ((nodeId: string, stateJson: string, summary?: string | null) => void) | undefined;
    onResizeWidgetNode?: ((nodeId: string, width: number, height: number) => void) | undefined;
    getWidgetHtml?: ((nodeId: string) => string | null) | undefined;
    onMessage: (nodeId: string, raw: unknown) => boolean;
    onTimeout: (nodeId: string) => void;
    onDone: () => void;
  }

  const p: Props = $props();
</script>

<div class="pointer-events-none absolute inset-0 overflow-hidden" style:z-index={CANVAS_Z.widgets}>
  {#each p.widgets as widget (widget.node_id)}
    {@const isActive = !p.readOnly && p.activeWidget?.node_id === widget.node_id && widget.is_interacting}
    {@const isLiveFrame = isLiveAppFrameWidget(widget)}
    {@const mountLiveHtml = !p.readOnly && !isLiveFrame && (isActive || p.liveIds.has(widget.node_id))}
    {#if (isActive && isLiveFrame) || mountLiveHtml}
      {@const liveInCanvas = Boolean(p.liveHtmlInCanvas && !widget.untrusted)}
      {@const compositorZoom = !isLiveFrame && !liveInCanvas}
      {@const zoom = Math.max(0.01, widget.zoom)}
      {@const boxW = compositorZoom ? Math.max(1, Math.round(widget.screen_width / zoom)) : widget.screen_width}
      {@const boxH = compositorZoom ? Math.max(1, Math.round(widget.screen_height / zoom)) : widget.screen_height}
      {@const tx = compositorZoom ? widget.screen_x + (widget.screen_width - boxW) * 0.5 : widget.screen_x}
      {@const ty = compositorZoom ? widget.screen_y + (widget.screen_height - boxH) * 0.5 : widget.screen_y}
      {@const radiusPx = compositorZoom ? 12 : 12 * widget.zoom}
      {@const transform = compositorZoom
        ? `translate3d(${tx}px, ${ty}px, 0) rotate(${widget.rotation_rad}rad) scale(${widget.screen_width / boxW}, ${widget.screen_height / boxH})`
        : `translate3d(${tx}px, ${ty}px, 0) rotate(${widget.rotation_rad}rad)`}
      <div
        data-widget-id={widget.node_id}
        class="pointer-events-none absolute top-0 left-0 origin-center will-change-transform [contain:layout_style]"
        style:width="{boxW}px"
        style:height="{boxH}px"
        style:border-radius="calc({radiusPx}px * var(--squircle-scale))"
        style:transform
      >
        {#if isLiveFrame}
          <LiveFrameOverlay
            {widget}
            status={p.liveFrameStatuses?.get(widget.node_id) ?? null}
            onUpdateState={(id: string, json: string, summary?: string | null) =>
              p.onUpdateWidgetState?.(id, json, summary)}
            onResizeNode={(id: string, w: number, h: number) => p.onResizeWidgetNode?.(id, w, h)}
            onWheel={p.onWidgetWheel}
            onDone={p.onDone}
          />
        {:else}
          <WidgetSandbox
            {widget}
            nonce={p.resetNonce}
            interactive={p.widgetsInteractive}
            cameraMoving={p.cameraMoving}
            yielded={p.yielded}
            {liveInCanvas}
            liveCanvasHost={p.liveCanvasHost}
            getWidgetHtml={p.getWidgetHtml}
            onWheel={p.onWidgetWheel}
            onPointer={p.onWidgetPointer}
            onMessage={p.onMessage}
            onTimeout={p.onTimeout}
          />
        {/if}
      </div>
    {/if}
  {/each}
</div>
