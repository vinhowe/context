<script lang="ts">
  import { CANVAS_Z } from "#lib/canvas-layers";
  import InlineTitleInput from "#lib/components/InlineTitleInput.svelte";
  import { isLiveAppFrameWidget, parseLiveFrameState } from "#lib/live-frames";
  import type { VimSubMode } from "#lib/live-preview";
  import type { VisibleWidget } from "#lib/wasm/widget-types";

  interface Props {
    widgets: VisibleWidget[];
    editingWidgetId: string | null;
    vimMode?: boolean;
    onVimSubModeChange?: ((mode: VimSubMode | null) => void) | undefined;
    onCommitTitle: (nodeId: string, title: string) => void;
    onCancelEdit: () => void;
  }

  const {
    widgets,
    editingWidgetId,
    vimMode = false,
    onVimSubModeChange,
    onCommitTitle,
    onCancelEdit,
  }: Props = $props();

  const LEGACY_LIVE_FRAME_TITLE = "localhost:5175";

  const editingWidget = $derived(editingWidgetId ? (widgets.find((w) => w.node_id === editingWidgetId) ?? null) : null);

  function extractHost(url: string): string | null {
    const trimmed = url.trim().replace(/^https?:\/\//i, "");
    const authority = trimmed.split(/[/?#]/)[0]?.trim() ?? "";
    const host = authority.replace(/^www\./i, "");
    return host.length > 0 ? host : null;
  }

  function isStaleLegacyFrameTitle(widget: VisibleWidget, raw: string, liveHost: string | null): boolean {
    return (
      isLiveAppFrameWidget(widget) &&
      raw === LEGACY_LIVE_FRAME_TITLE &&
      liveHost !== null &&
      liveHost !== LEGACY_LIVE_FRAME_TITLE
    );
  }

  function resolveTitleMeta(widget: VisibleWidget): {
    defaultLabel: string;
    initialTitle: string;
    hasCustomTitle: boolean;
  } {
    const liveHost = isLiveAppFrameWidget(widget)
      ? extractHost(parseLiveFrameState(widget.state_json)?.url ?? "")
      : null;
    const defaultLabel = liveHost ?? (isLiveAppFrameWidget(widget) ? "Website" : widget.bundle_id);
    const raw = widget.title?.trim() ?? "";
    const hasCustomTitle = raw.length > 0 && !isStaleLegacyFrameTitle(widget, raw, liveHost);
    return { defaultLabel, initialTitle: hasCustomTitle ? raw : defaultLabel, hasCustomTitle };
  }

  const titleMeta = $derived(editingWidget ? resolveTitleMeta(editingWidget) : null);

  function handleCommit(value: string): void {
    const current = editingWidget;
    if (!current) return;
    const meta = resolveTitleMeta(current);
    const trimmed = value.trim();
    if (!meta.hasCustomTitle && trimmed === meta.initialTitle) {
      onCancelEdit();
      return;
    }
    onCommitTitle(current.node_id, trimmed);
  }
</script>

{#if editingWidget && titleMeta}
  <div class="pointer-events-none absolute inset-0 overflow-hidden" style:z-index={CANVAS_Z.sections}>
    {#key editingWidget.node_id}
      {@const maxWidthPx = Math.max(110, Math.min(editingWidget.screen_width, 280))}
      <div
        data-widget-title-id={editingWidget.node_id}
        class="absolute top-0 left-0 flex items-center"
        style:transform="translate3d({editingWidget.screen_x}px, {editingWidget.screen_y - 28}px, 0)"
        style:height="24px"
      >
        <InlineTitleInput
          data-widget-title-input=""
          placeholder={titleMeta.defaultLabel}
          initialValue={titleMeta.initialTitle}
          {vimMode}
          {onVimSubModeChange}
          onCommit={handleCommit}
          onCancel={onCancelEdit}
          class="pointer-events-auto h-full min-w-28 rounded-control border border-foreground bg-surface px-2 font-sans text-2xs font-medium text-foreground shadow-sm outline-none [field-sizing:content]"
          style="max-width: {maxWidthPx}px"
        />
      </div>
    {/key}
  </div>
{/if}
