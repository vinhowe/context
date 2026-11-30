<script lang="ts">
  import { CANVAS_Z } from "#lib/canvas-layers";
  import WidgetSandbox from "#lib/components/WidgetSandbox.svelte";
  import type { VisibleWidget } from "#lib/wasm/widget-types";

  interface Props {
    widgets: VisibleWidget[];
    activeWidget: VisibleWidget | null;
    sandboxNonce: number;
    readOnly: boolean;
    onMessage: (nodeId: string, raw: unknown) => boolean;
    onTimeout: (nodeId: string) => void;
    onDone: () => void;
  }

  const p: Props = $props();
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
        <WidgetSandbox
          {widget}
          nonce={p.sandboxNonce}
          onMessage={p.onMessage}
          onTimeout={p.onTimeout}
          onDone={p.onDone}
        />
      </div>
    {/if}
  {/each}
</div>
