<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import type { SelectionStyleActions } from "#lib/canvas-actions";
  import { adaptOklchForTheme, type OklchColor } from "#lib/color";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import ColorSwatch from "#lib/components/ColorSwatch.svelte";
  import NumericStepper from "#lib/components/NumericStepper.svelte";
  import SelectionCardControls from "#lib/components/SelectionCardControls.svelte";
  import SelectionTextControls from "#lib/components/SelectionTextControls.svelte";
  import ToolbarIconButton from "#lib/components/ToolbarIconButton.svelte";
  import { Button, FloatingBar, type IconName, Separator } from "@context/ui";
  import { connectorCapPreset, sameOklchSwatch } from "#lib/selection-style";
  import type {
    CardStyleView,
    ConnectorCap,
    ConnectorRouting,
    ConnectorStyleView,
    InkStyleView,
    LinkUnfurlSize,
    LinkUnfurlStyleView,
    MediaFrame,
    MediaStyleView,
    SectionStyleView,
    TextStyleView,
  } from "#lib/wasm/bridge";
  import type { ContextAction } from "#lib/wasm/types";

  interface Props {
    isApple?: boolean;
    isDark?: boolean;
    hasSelection: boolean;
    selectedCount: number;
    isEditing: boolean;
    canGroup: boolean;
    canUngroup: boolean;
    activeMediaLock: boolean | null;
    activeAspectLock?: boolean | null;
    contextActions: ContextAction[];
    textStyle: TextStyleView | null;
    cardStyle?: CardStyleView | null;
    inkStyle: InkStyleView | null;
    sectionStyle: SectionStyleView | null;
    connectorStyle: ConnectorStyleView | null;
    mediaStyle?: MediaStyleView | null;
    linkUnfurlStyle?: LinkUnfurlStyleView | null;
    colorPresets: OklchColor[];
    styleActions: SelectionStyleActions;
    onEditConnectorLabel: () => void;
    onRunAction: (actionId: string) => void;
  }

  const SWATCH_TOL = { l: 0.04, c: 0.04, h: 8 };

  const CONNECTOR_CAPS: readonly {
    id: "none" | "end" | "both";
    copyId: string;
    icon: IconName;
    start: ConnectorCap;
    end: ConnectorCap;
  }[] = [
    { id: "none", copyId: "selection.caps_none", icon: "minus", start: "none", end: "none" },
    { id: "end", copyId: "selection.caps_end", icon: "arrow-right", start: "none", end: "arrow" },
    { id: "both", copyId: "selection.caps_both", icon: "move-h", start: "arrow", end: "arrow" },
  ];

  const CONNECTOR_ROUTING: readonly { id: ConnectorRouting; copyId: string; icon: IconName }[] = [
    { id: "elbow", copyId: "connector.routing_elbow", icon: "connector" },
    { id: "straight", copyId: "connector.routing_straight", icon: "line-straight" },
  ];

  const MEDIA_FRAMES: readonly { id: MediaFrame; copyId: string; icon: IconName }[] = [
    { id: "none", copyId: "media_style.frame_none", icon: "ban" },
    { id: "subtle", copyId: "media_style.frame_subtle", icon: "square" },
    { id: "photo", copyId: "media_style.frame_photo", icon: "photo-frame" },
  ];

  const LINK_UNFURL_SIZES: readonly { id: LinkUnfurlSize; copyId: string; tooltipCopyId: string }[] = [
    { id: "small", copyId: "link_unfurl.size_small", tooltipCopyId: "link_unfurl.size_small_tooltip" },
    { id: "big", copyId: "link_unfurl.size_big", tooltipCopyId: "link_unfurl.size_big_tooltip" },
  ];

  const ALIGN_CONTROLS: readonly { id: string; label: string; icon: IconName; minCount?: number }[] = [
    { id: "arrange.align_left", label: "Align Left", icon: "align-left" },
    { id: "arrange.align_center", label: "Align Horizontal Centers", icon: "align-center-h" },
    { id: "arrange.align_right", label: "Align Right", icon: "align-right" },
    { id: "arrange.align_top", label: "Align Top", icon: "align-top" },
    { id: "arrange.align_middle", label: "Align Vertical Centers", icon: "align-center-v" },
    { id: "arrange.align_bottom", label: "Align Bottom", icon: "align-bottom" },
    { id: "arrange.distribute_horizontal", label: "Distribute Horizontally", icon: "distribute-h", minCount: 3 },
    { id: "arrange.distribute_vertical", label: "Distribute Vertically", icon: "distribute-v", minCount: 3 },
  ];

  const p: Props = $props();
  const copyStore = getCopyStore();

  const canToggleLock = $derived(
    p.activeMediaLock !== null || p.contextActions.some((a) => a.id === "arrange.toggle_lock"),
  );
  const canToggleAspectLock = $derived(
    p.activeAspectLock !== null && p.activeAspectLock !== undefined
      ? true
      : p.contextActions.some((a) => a.id === "arrange.toggle_aspect_lock"),
  );
  const hasUnlockedSelection = $derived(p.contextActions.some((a) => a.id === "edit.delete_selection"));
  const isMediaLocked = $derived(p.activeMediaLock === true);
  const isAspectLocked = $derived(p.activeAspectLock === true);
  const sectionHidden = $derived(p.sectionStyle?.is_hidden === true);
  const capPreset = $derived(p.connectorStyle ? connectorCapPreset(p.connectorStyle) : null);
  const canCropMedia = $derived(p.selectedCount === 1 && p.activeMediaLock !== true);
  const hasMediaCrop = $derived(p.mediaStyle?.is_cropped !== false);

  const hasTextOrCard = $derived(p.textStyle !== null || Boolean(p.cardStyle));
  const hasBeforeSection = $derived(hasTextOrCard || p.inkStyle !== null);
  const hasBeforeConnector = $derived(hasBeforeSection || p.sectionStyle !== null);
  const hasBeforeMedia = $derived(hasBeforeConnector || p.connectorStyle !== null);
  const hasBeforeLinkUnfurl = $derived(hasBeforeMedia || Boolean(p.mediaStyle));
  const hasAnyStyle = $derived(hasBeforeLinkUnfurl || Boolean(p.linkUnfurlStyle));

  const apple = $derived(Boolean(p.isApple));
  const mod = $derived(apple ? "⌘" : "Ctrl+");
  const shift = $derived(apple ? "⇧⌘" : "Ctrl+Shift+");

  interface SelectionAction {
    id: string;
    action?: string;
    label: string;
    icon: IconName;
    shortcut: string;
    gate?: "canGroup" | "canUngroup";
    destructive?: boolean;
  }

  const selectionActions: SelectionAction[] = $derived([
    { id: "arrange.group", label: "Group Selection", icon: "group", shortcut: `${mod}G`, gate: "canGroup" },
    { id: "arrange.ungroup", label: "Ungroup Selection", icon: "ungroup", shortcut: `${shift}G`, gate: "canUngroup" },
    { id: "edit.duplicate_selection", action: "duplicate", label: "Duplicate", icon: "copy", shortcut: `${mod}D` },
    { id: "arrange.bring_forward", label: "Bring to Front", icon: "arrow-up", shortcut: `${mod}]` },
    { id: "arrange.send_backward", label: "Send to Back", icon: "arrow-down", shortcut: `${mod}[` },
    {
      id: "edit.delete_selection",
      action: "delete",
      label: "Delete",
      icon: "trash",
      shortcut: apple ? "⌫" : "Del",
      destructive: true,
    },
  ]);

  function preventFocusLoss(e: MouseEvent): void {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    e.preventDefault();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions (prevent mousedown on the floating toolbar from blurring the active canvas text editor) -->
<div
  data-selection-bar
  data-text-inspector={p.textStyle ? "" : undefined}
  class="pointer-events-none flex w-full min-w-0 max-w-full justify-center"
  onmousedown={preventFocusLoss}
>
  <FloatingBar class="no-scrollbar max-w-full flex-nowrap overflow-x-auto touch-pan-x">
    {#if p.textStyle}
      <SelectionTextControls
        textStyle={p.textStyle}
        verticalAlign={p.cardStyle?.vertical_align}
        showVerticalAlign={Boolean(p.cardStyle)}
        styleActions={p.styleActions}
      />
    {/if}

    {#if p.cardStyle}
      <SelectionCardControls
        isDark={p.isDark ?? false}
        cardStyle={p.cardStyle}
        colorPresets={p.colorPresets}
        hasPreceding={p.textStyle !== null}
        styleActions={p.styleActions}
      />
    {/if}

    {#if p.inkStyle}
      {#if hasTextOrCard}
        <Separator />
      {/if}
      <div class="flex shrink-0 items-center gap-0.5" data-ink-inspector>
        {#each p.colorPresets as swatch, idx (idx)}
          <ColorSwatch
            color={adaptOklchForTheme(swatch, p.isDark ?? false)}
            active={sameOklchSwatch(swatch, p.inkStyle.color)}
            label="Recolor selected ink"
            size="sm"
            onclick={() => p.styleActions.setInkColor(swatch.l, swatch.c, swatch.h)}
          />
        {/each}
      </div>
      <NumericStepper
        decrementCopyId="selection.thinner_stroke"
        incrementCopyId="selection.thicker_stroke"
        value={p.inkStyle.base_width}
        valueProps={{ "data-ink-width-value": "" }}
        onDecrement={() => p.styleActions.adjustInkWidth(-1)}
        onIncrement={() => p.styleActions.adjustInkWidth(1)}
      />
    {/if}

    {#if p.sectionStyle}
      {#if hasBeforeSection}
        <Separator />
      {/if}
      <div class="flex shrink-0 items-center gap-0.5" data-section-inspector>
        {#each p.colorPresets as swatch, idx (idx)}
          <ColorSwatch
            color={swatch}
            active={sameOklchSwatch(swatch, p.sectionStyle.fill, SWATCH_TOL)}
            label="Change section tint"
            size="sm"
            onclick={() => p.styleActions.setSectionFill(swatch.l, swatch.c, swatch.h)}
          />
        {/each}
        <Separator />
        <ToolbarIconButton
          icon={sectionHidden ? "eye" : "eye-off"}
          copyId={sectionHidden ? "section.reveal" : "section.hide"}
          active={sectionHidden}
          data-section-hidden={sectionHidden ? "true" : "false"}
          onclick={() => p.styleActions.setSectionHidden(!sectionHidden)}
        />
      </div>
    {/if}

    {#if p.connectorStyle}
      {#if hasBeforeConnector}
        <Separator />
      {/if}
      <div class="flex shrink-0 items-center gap-0.5" data-connector-inspector>
        {#each p.colorPresets as swatch, idx (idx)}
          <ColorSwatch
            color={adaptOklchForTheme(swatch, p.isDark ?? false)}
            active={sameOklchSwatch(swatch, p.connectorStyle.color, SWATCH_TOL)}
            label="Recolor connector"
            size="sm"
            onclick={() => p.styleActions.setConnectorColor(swatch.l, swatch.c, swatch.h)}
          />
        {/each}
      </div>
      <NumericStepper
        decrementCopyId="selection.thinner_connector"
        incrementCopyId="selection.thicker_connector"
        value={p.connectorStyle.width}
        valueProps={{ "data-connector-width-value": "" }}
        onDecrement={() => p.styleActions.adjustConnectorWidth(-1)}
        onIncrement={() => p.styleActions.adjustConnectorWidth(1)}
      />
      <Separator />
      {#each CONNECTOR_CAPS as cap (cap.id)}
        <ToolbarIconButton
          icon={cap.icon}
          copyId={cap.copyId}
          active={capPreset === cap.id}
          data-connector-caps={cap.id}
          onclick={() => p.styleActions.setConnectorCaps(cap.start, cap.end)}
        />
      {/each}
      <Separator />
      {#each CONNECTOR_ROUTING as route (route.id)}
        <ToolbarIconButton
          icon={route.icon}
          copyId={route.copyId}
          active={p.connectorStyle.routing === route.id}
          data-connector-routing={route.id}
          onclick={() => p.styleActions.setConnectorRouting(route.id)}
        />
      {/each}
      <ToolbarIconButton
        icon="tag"
        copyId="connector.edit_label_action"
        data-connector-edit-label
        onclick={p.onEditConnectorLabel}
      />
    {/if}

    {#if p.mediaStyle}
      {#if hasBeforeMedia}
        <Separator />
      {/if}
      <div class="flex shrink-0 items-center gap-0.5" data-media-inspector>
        {#if canCropMedia}
          <ToolbarIconButton
            icon="crop"
            copyId={p.mediaStyle.is_cropping ? "media_style.done_cropping" : "media_style.crop"}
            active={p.mediaStyle.is_cropping}
            data-media-crop
            onclick={() => p.styleActions.setMediaCropping(!p.mediaStyle?.is_cropping)}
          />
        {/if}
        {#if hasMediaCrop}
          <ToolbarIconButton
            icon="rotate-ccw"
            copyId="media_style.reset_crop"
            data-media-crop-reset
            onclick={p.styleActions.resetMediaCrop}
          />
        {/if}
        {#if canCropMedia || hasMediaCrop}
          <Separator />
        {/if}
        {#each MEDIA_FRAMES as frame (frame.id)}
          <ToolbarIconButton
            icon={frame.icon}
            copyId={frame.copyId}
            active={p.mediaStyle.frame === frame.id}
            data-media-frame={frame.id}
            onclick={() => p.styleActions.setMediaFrame(frame.id)}
          />
        {/each}
      </div>
    {/if}

    {#if p.linkUnfurlStyle}
      {#if hasBeforeLinkUnfurl}
        <Separator />
      {/if}
      <div class="flex shrink-0 items-center gap-0.5" data-link-unfurl-inspector>
        {#each LINK_UNFURL_SIZES as opt (opt.id)}
          {@const active = p.linkUnfurlStyle.size === opt.id}
          {@const tooltip = copyText(copyStore, opt.tooltipCopyId).text}
          <CanvasTooltip label={tooltip} side="top">
            <Button
              data-link-unfurl-size={opt.id}
              variant={active ? "default" : "ghost"}
              aria-pressed={active}
              aria-label={tooltip}
              class="px-2 text-xs"
              onclick={() => p.styleActions.setLinkUnfurlSize(opt.id)}
            >
              <Copy id={opt.copyId} />
            </Button>
          </CanvasTooltip>
        {/each}
      </div>
    {/if}

    {#if !p.isEditing && p.hasSelection}
      {#if p.selectedCount >= 2}
        <Separator />
        <div class="flex shrink-0 items-center gap-0.5" data-align-controls>
          {#each ALIGN_CONTROLS as ctrl (ctrl.id)}
            {@const isDisabled =
              !hasUnlockedSelection || (ctrl.minCount !== undefined && p.selectedCount < ctrl.minCount)}
            <ToolbarIconButton
              icon={ctrl.icon}
              label={ctrl.label}
              disabled={isDisabled}
              data-selection-action={ctrl.id.replace("arrange.", "")}
              class="h-7 w-7 px-0 md:w-auto md:px-1.5"
              onclick={() => p.onRunAction(ctrl.id)}
            />
          {/each}
        </div>
      {/if}
      {#if hasAnyStyle || p.selectedCount >= 2}
        <Separator />
      {/if}
      <div class="flex shrink-0 items-center gap-0.5">
        {#if canToggleLock}
          <ToolbarIconButton
            icon={isMediaLocked ? "lock-open" : "lock"}
            copyId={isMediaLocked ? "action.unlock_selection" : "action.lock_selection"}
            shortcut={`${shift}L`}
            active={isMediaLocked}
            pressed={p.activeMediaLock === null ? "mixed" : isMediaLocked}
            data-selection-action="toggle_lock"
            onclick={() => p.onRunAction("arrange.toggle_lock")}
          />
        {/if}
        {#if canToggleAspectLock}
          <ToolbarIconButton
            icon="proportions"
            copyId={isAspectLocked ? "action.unlock_aspect_ratio" : "action.lock_aspect_ratio"}
            active={isAspectLocked}
            pressed={p.activeAspectLock === null || p.activeAspectLock === undefined ? "mixed" : isAspectLocked}
            data-selection-action="toggle_aspect_lock"
            onclick={() => p.onRunAction("arrange.toggle_aspect_lock")}
          />
        {/if}
        {#each selectionActions as btn (btn.id)}
          {#if btn.gate === undefined || p[btn.gate]}
            {@const isDisabled = btn.gate === undefined && !hasUnlockedSelection}
            <ToolbarIconButton
              icon={btn.icon}
              label={btn.label}
              shortcut={btn.shortcut}
              align={btn.destructive ? "end" : "center"}
              variant={btn.destructive ? "ghost-destructive" : "ghost"}
              disabled={isDisabled}
              data-selection-action={btn.action ?? btn.id.replace("arrange.", "")}
              onclick={() => p.onRunAction(btn.id)}
            />
          {/if}
        {/each}
      </div>
    {/if}
  </FloatingBar>
</div>
