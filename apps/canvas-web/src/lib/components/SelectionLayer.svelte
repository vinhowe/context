<script lang="ts">
  import { computeRotateStem } from "#lib/selection-overlay";
  import type { SelectionOverlayView } from "#lib/wasm/bridge";

  interface Props {
    overlay: SelectionOverlayView;
    editing: boolean;
  }

  const { overlay, editing }: Props = $props();

  const rotateStem = $derived(computeRotateStem(overlay.handles, overlay.rotate_handle));

  const lassoPoints = $derived(
    overlay.lasso_polygon.length >= 2 ? overlay.lasso_polygon.map((pt) => `${pt.x},${pt.y}`).join(" ") : "",
  );
</script>

<div class="pointer-events-none fixed inset-0 z-[8] overflow-hidden" aria-hidden="true">
  {#if !editing && overlay.hover_box}
    {@const hb = overlay.hover_box}
    <div
      data-selection-hover
      class="absolute top-0 left-0 origin-center rounded-[2px] border border-foreground/30"
      style:width="{hb.width}px"
      style:height="{hb.height}px"
      style:transform="translate3d({hb.x}px, {hb.y}px, 0) rotate({hb.rotation_rad}rad)"
    ></div>
  {/if}

  {#if !editing && overlay.selection_box}
    {@const sb = overlay.selection_box}
    <div
      data-selection-box
      data-selected-count={overlay.selected_ids.length}
      class="absolute top-0 left-0 origin-center border-[1.5px] border-foreground/85"
      style:width="{sb.width}px"
      style:height="{sb.height}px"
      style:transform="translate3d({sb.x}px, {sb.y}px, 0) rotate({sb.rotation_rad}rad)"
    ></div>

    {#if rotateStem}
      <svg class="fixed inset-0 h-full w-full overflow-visible">
        <line
          x1={rotateStem.x1}
          y1={rotateStem.y1}
          x2={rotateStem.x2}
          y2={rotateStem.y2}
          stroke="currentColor"
          stroke-width="1"
          class="text-foreground/60"
        />
      </svg>
    {/if}

    {#each overlay.handles as handle (handle.kind)}
      <div
        data-selection-handle={handle.kind}
        class="absolute top-0 left-0 size-2 rounded-[1.5px] border border-foreground bg-surface shadow-xs"
        style:transform="translate3d({handle.x}px, {handle.y}px, 0) translate(-50%, -50%) rotate({sb.rotation_rad}rad)"
      ></div>
    {/each}

    {#if overlay.rotate_handle}
      <div
        data-selection-rotate
        class="absolute top-0 left-0 size-4 rounded-full border-[1.5px] border-foreground bg-surface shadow-xs"
        style:transform="translate3d({overlay.rotate_handle.x}px, {overlay.rotate_handle.y}px, 0) translate(-50%, -50%)"
      ></div>
    {/if}
  {/if}

  {#if overlay.marquee}
    {@const mq = overlay.marquee}
    <div
      data-selection-marquee
      class="absolute top-0 left-0 border border-foreground/60 bg-foreground/8"
      style:left="{mq.x}px"
      style:top="{mq.y}px"
      style:width="{mq.width}px"
      style:height="{mq.height}px"
    ></div>
  {/if}

  {#if overlay.creating_text}
    {@const ct = overlay.creating_text}
    <div
      data-creating-text-box
      class="absolute top-0 left-0 border border-dashed border-foreground/55 bg-foreground/4"
      style:left="{ct.x}px"
      style:top="{ct.y}px"
      style:width="{ct.width}px"
      style:height="{ct.height}px"
    ></div>
  {/if}

  {#if overlay.creating_card}
    {@const cc = overlay.creating_card}
    <div
      data-creating-card-box
      class="absolute top-0 left-0 rounded-[10px] border border-dashed border-foreground/60 bg-surface/65 shadow-xs"
      style:left="{cc.x}px"
      style:top="{cc.y}px"
      style:width="{cc.width}px"
      style:height="{cc.height}px"
    ></div>
  {/if}

  {#if overlay.creating_section}
    {@const cs = overlay.creating_section}
    <div
      data-creating-section-box
      class="absolute top-0 left-0 rounded-[12px] border border-dashed border-foreground/60 bg-foreground/6"
      style:left="{cs.x}px"
      style:top="{cs.y}px"
      style:width="{cs.width}px"
      style:height="{cs.height}px"
    ></div>
  {/if}

  {#if lassoPoints}
    <svg class="fixed inset-0 h-full w-full overflow-visible" data-selection-lasso>
      <polygon
        points={lassoPoints}
        fill="currentColor"
        fill-opacity="0.06"
        stroke="currentColor"
        stroke-opacity="0.72"
        stroke-width="1.25"
        stroke-dasharray="4 3"
        class="text-foreground"
      />
    </svg>
  {/if}

  {#if !editing && overlay.connector_handles}
    {@const ch = overlay.connector_handles}
    <div
      data-connector-handle="start"
      data-bound={ch.start_bound}
      class="absolute top-0 left-0 size-3 rounded-full border-[1.5px] border-foreground shadow-xs {ch.start_bound
        ? 'bg-foreground'
        : 'bg-surface'}"
      style:transform="translate3d({ch.start.x}px, {ch.start.y}px, 0) translate(-50%, -50%)"
    ></div>
    <div
      data-connector-handle="end"
      data-bound={ch.end_bound}
      class="absolute top-0 left-0 size-3 rounded-full border-[1.5px] border-foreground shadow-xs {ch.end_bound
        ? 'bg-foreground'
        : 'bg-surface'}"
      style:transform="translate3d({ch.end.x}px, {ch.end.y}px, 0) translate(-50%, -50%)"
    ></div>
  {/if}

  {#if overlay.connector_snap_point}
    {@const sp = overlay.connector_snap_point}
    <div
      data-connector-snap-point
      class="absolute top-0 left-0 size-3.5 rounded-full border-2 border-[oklch(0.62_0.19_255)] bg-[oklch(0.62_0.19_255)]/25"
      style:transform="translate3d({sp.x}px, {sp.y}px, 0) translate(-50%, -50%)"
    ></div>
  {/if}

  {#if overlay.snap_guides.length > 0}
    <svg class="fixed inset-0 h-full w-full overflow-visible">
      {#each overlay.snap_guides as g, i (i)}
        <line
          data-snap-guide={g.is_gap ? "gap" : "edge"}
          x1={g.x1}
          y1={g.y1}
          x2={g.x2}
          y2={g.y2}
          stroke={g.is_gap ? "oklch(0.62 0.21 25)" : "oklch(0.62 0.19 255)"}
          stroke-width="1"
          stroke-dasharray={g.is_gap ? "3 2" : undefined}
        />
      {/each}
    </svg>
  {/if}
</div>
