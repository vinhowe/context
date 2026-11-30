<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Blocks, TriangleExclamationPoint } from "@lucide/svelte";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import { isSafeImageDataUrl, type VisibleWidget } from "#lib/wasm/widget-types";
  import { formatWidgetStatePreview } from "#lib/widget-session";
  import WidgetSandbox from "#lib/components/WidgetSandbox.svelte";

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

  function widgetTitle(w: VisibleWidget): string {
    const trimmed = w.title?.trim() ?? "";
    return trimmed.length > 0 ? trimmed : w.bundle_id;
  }

  function widgetPreviewText(w: VisibleWidget): string {
    const trimmed = w.summary?.trim() ?? "";
    return trimmed.length > 0 ? trimmed : formatWidgetStatePreview(w.state_json);
  }
</script>

<div class="pointer-events-none fixed inset-0 overflow-hidden" style:z-index={CANVAS_Z.widgets}>
  {#each p.widgets as widget (widget.node_id)}
    {@const isActive = !p.readOnly && p.activeWidget?.node_id === widget.node_id && widget.is_interacting}
    {@const radiusPx = 12 * widget.zoom}
    <div
      data-widget-id={widget.node_id}
      aria-hidden={isActive ? undefined : "true"}
      class="absolute top-0 left-0 origin-center"
      style:width="{widget.screen_width}px"
      style:height="{widget.screen_height}px"
      style:border-radius="{radiusPx}px"
      style:transform="translate3d({widget.screen_x}px, {widget.screen_y}px, 0) rotate({widget.rotation_rad}rad)"
    >
      {#if isActive}
        <WidgetSandbox
          {widget}
          nonce={p.sandboxNonce}
          onMessage={p.onMessage}
          onTimeout={p.onTimeout}
          onDone={p.onDone}
        />
      {:else if widget.error_message}
        <div
          data-widget-fallback={widget.node_id}
          class="flex h-full w-full flex-col justify-between overflow-hidden rounded-[inherit] border border-destructive/40 bg-surface p-3 text-foreground shadow-sm"
        >
          <div class="flex items-center gap-2 text-xs font-medium text-destructive">
            <TriangleExclamationPoint class="size-4 shrink-0" />
            <span class="truncate">{widgetTitle(widget)}</span>
          </div>
          <p class="line-clamp-3 text-xs text-muted-foreground">{widget.error_message}</p>
          <div class="text-[11px] text-muted-foreground">
            <Copy id="widget.fallback_title" />
          </div>
        </div>
      {:else if widget.snapshot_data_url && isSafeImageDataUrl(widget.snapshot_data_url)}
        <div
          data-widget-snapshot={widget.node_id}
          class="h-full w-full overflow-hidden rounded-[inherit] border border-border bg-surface shadow-sm"
        >
          <img
            alt={widgetTitle(widget)}
            src={widget.snapshot_data_url}
            class="h-full w-full object-contain"
            draggable="false"
          />
        </div>
      {:else}
        {@const preview = widgetPreviewText(widget)}
        <div
          data-widget-preview={widget.node_id}
          class="flex h-full w-full flex-col justify-between overflow-hidden rounded-[inherit] border border-border bg-surface p-3 text-foreground shadow-sm"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
              <Blocks class="size-3.5 shrink-0 text-muted-foreground" />
              <span class="truncate">{widgetTitle(widget)}</span>
            </div>
            <span class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              <Copy id="widget.preview_badge" />
            </span>
          </div>
          {#if preview.length > 0}
            <p class="line-clamp-3 font-mono text-[11px] text-muted-foreground">{preview}</p>
          {:else}
            <p class="text-[11px] text-muted-foreground">
              <Copy id="widget.empty_state" />
            </p>
          {/if}
        </div>
      {/if}
    </div>
  {/each}
</div>
