<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import type { CanvasSessionController } from "#lib/canvas-session.svelte";
  import InlineTitleInput from "#lib/components/InlineTitleInput.svelte";
  import { isLiveAppFrameWidget, parseLiveFrameState } from "#lib/live-frames";
  import type { VisibleWidget } from "#lib/wasm/widget-types";

  const { session }: { session: CanvasSessionController } = $props();
  const copyStore = getCopyStore();
  const connectorPlaceholder = $derived(copyText(copyStore, "connector.label_placeholder").text);
  const LEGACY_LIVE_FRAME_TITLE = "localhost:5175";

  function resolveWidgetTitle(widget: VisibleWidget) {
    const liveHost = isLiveAppFrameWidget(widget)
      ? (() => {
          const url = parseLiveFrameState(widget.state_json)?.url ?? "";
          const authority =
            url
              .trim()
              .replace(/^https?:\/\//i, "")
              .split(/[/?#]/)[0]
              ?.trim() ?? "";
          const host = authority.replace(/^www\./i, "");
          return host.length > 0 ? host : null;
        })()
      : null;
    const defaultLabel = liveHost ?? (isLiveAppFrameWidget(widget) ? "Website" : widget.bundle_id);
    const raw = widget.title?.trim() ?? "";
    const staleLegacy =
      isLiveAppFrameWidget(widget) && raw === LEGACY_LIVE_FRAME_TITLE && liveHost !== null && liveHost !== raw;
    const hasCustomTitle = raw.length > 0 && !staleLegacy;
    return { defaultLabel, initialTitle: hasCustomTitle ? raw : defaultLabel, hasCustomTitle };
  }

  const editingSection = $derived(
    session.inlineEdit.sectionId
      ? (session.view.visibleSections.find((s) => s.node_id === session.inlineEdit.sectionId) ?? null)
      : null,
  );
  const editingConnector = $derived(
    session.inlineEdit.connectorId
      ? (session.view.visibleConnectors.find((c) => c.node_id === session.inlineEdit.connectorId) ?? null)
      : null,
  );
  const editingWidget = $derived(
    session.inlineEdit.widgetId
      ? (session.widgetView.widgets.find((w) => w.node_id === session.inlineEdit.widgetId) ?? null)
      : null,
  );
  const widgetMeta = $derived(editingWidget ? resolveWidgetTitle(editingWidget) : null);

  function commitSection(value: string): void {
    const current = editingSection;
    if (!current) return;
    session.inlineEdit.commit("section", current.node_id, value);
  }

  function commitConnector(value: string): void {
    const current = editingConnector;
    if (!current) return;
    session.inlineEdit.commit("connector", current.node_id, value);
  }

  function commitWidget(value: string): void {
    const current = editingWidget;
    const meta = widgetMeta;
    if (!current || !meta) return;
    const trimmed = value.trim();
    if (!meta.hasCustomTitle && trimmed === meta.initialTitle) {
      session.inlineEdit.set("widget", null);
      return;
    }
    session.inlineEdit.commit("widget", current.node_id, trimmed);
  }
</script>

{#if editingSection}
  <div class="pointer-events-none absolute inset-0 overflow-clip" style:z-index={CANVAS_Z.sections}>
    {#key editingSection.node_id}
      <div
        data-section-id={editingSection.node_id}
        data-section-title={editingSection.title}
        class="absolute top-0 left-0 flex items-center"
        style:transform="translate3d({editingSection.header_x}px, {editingSection.header_y}px, 0)"
        style:min-width="{editingSection.header_width}px"
        style:height="{editingSection.header_height}px"
      >
        <InlineTitleInput
          data-section-title-input=""
          initialValue={editingSection.title}
          vimMode={session.toolPrefs.vim_mode}
          onVimSubModeChange={session.setVimSubMode}
          onCommit={commitSection}
          onCancel={() => session.inlineEdit.set("section", null)}
          class="pointer-events-auto h-full min-w-28 rounded-control border border-foreground bg-surface px-2 font-sans font-medium text-foreground shadow-sm outline-none"
          style="font-size: {Math.max(10, 12 * editingSection.zoom)}px"
        />
      </div>
    {/key}
  </div>
{/if}

{#if editingConnector}
  <div class="pointer-events-none absolute inset-0 overflow-clip" style:z-index={CANVAS_Z.connectorLabels}>
    {#key editingConnector.node_id}
      <div
        data-connector-id={editingConnector.node_id}
        data-connector-label={editingConnector.label ?? ""}
        class="absolute top-0 left-0 flex items-center"
        style:transform="translate3d({editingConnector.mid_x}px, {editingConnector.mid_y}px, 0) translate(-50%, -50%)"
      >
        <InlineTitleInput
          data-connector-label-input=""
          placeholder={connectorPlaceholder}
          initialValue={editingConnector.label ?? ""}
          vimMode={session.toolPrefs.vim_mode}
          onVimSubModeChange={session.setVimSubMode}
          onCommit={commitConnector}
          onCancel={() => session.inlineEdit.set("connector", null)}
          class="pointer-events-auto h-6 min-w-21 rounded-control border border-foreground bg-surface px-2 text-center font-sans font-medium text-foreground shadow-sm outline-none placeholder:text-muted-foreground"
          style="font-size: {Math.max(10, 12 * editingConnector.zoom)}px"
        />
      </div>
    {/key}
  </div>
{/if}

{#if editingWidget && widgetMeta}
  <div class="pointer-events-none absolute inset-0 overflow-clip" style:z-index={CANVAS_Z.sections}>
    {#key editingWidget.node_id}
      <div
        data-widget-title-id={editingWidget.node_id}
        class="absolute top-0 left-0 flex items-center"
        style:transform="translate3d({editingWidget.screen_x}px, {editingWidget.screen_y - 28}px, 0)"
        style:height="24px"
      >
        <InlineTitleInput
          data-widget-title-input=""
          placeholder={widgetMeta.defaultLabel}
          initialValue={widgetMeta.initialTitle}
          vimMode={session.toolPrefs.vim_mode}
          onVimSubModeChange={session.setVimSubMode}
          onCommit={commitWidget}
          onCancel={() => session.inlineEdit.set("widget", null)}
          class="pointer-events-auto h-full min-w-28 rounded-control border border-foreground bg-surface px-2 font-sans text-2xs font-medium text-foreground shadow-sm outline-none [field-sizing:content]"
          style="max-width: {Math.max(110, Math.min(editingWidget.screen_width, 280))}px"
        />
      </div>
    {/key}
  </div>
{/if}
