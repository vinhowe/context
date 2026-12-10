<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import type { SelectionStyleActions } from "#lib/canvas-actions";
  import { adaptOklchForTheme, type OklchColor } from "#lib/color";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import ColorSwatch from "#lib/components/ColorSwatch.svelte";
  import SelectionAlignControls from "#lib/components/SelectionAlignControls.svelte";
  import SelectionCardControls from "#lib/components/SelectionCardControls.svelte";
  import SelectionLinkUnfurlControls from "#lib/components/SelectionLinkUnfurlControls.svelte";
  import SelectionMediaControls from "#lib/components/SelectionMediaControls.svelte";
  import SelectionStyleSwatches from "#lib/components/SelectionStyleSwatches.svelte";
  import SelectionTextControls from "#lib/components/SelectionTextControls.svelte";
  import { Button, FloatingBar, Icon, type IconName, Separator } from "@context/ui";
  import { formatMixedNumber, sameOklchSwatch } from "#lib/selection-style";
  import type {
    CardStyleView,
    ConnectorStyleView,
    InkStyleView,
    LinkUnfurlStyleView,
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
  const lockCopyId = $derived(isMediaLocked ? "action.unlock_selection" : "action.lock_selection");
  const lockLabel = $derived(copyText(copyStore, lockCopyId).text);
  const isAspectLocked = $derived(p.activeAspectLock === true);
  const aspectLockCopyId = $derived(isAspectLocked ? "action.unlock_aspect_ratio" : "action.lock_aspect_ratio");
  const aspectLockLabel = $derived(copyText(copyStore, aspectLockCopyId).text);
  const thinnerStrokeLabel = $derived(copyText(copyStore, "selection.thinner_stroke").text);
  const thickerStrokeLabel = $derived(copyText(copyStore, "selection.thicker_stroke").text);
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

  const onThinStroke = (): void => p.styleActions.adjustInkWidth(-1);
  const onThickStroke = (): void => p.styleActions.adjustInkWidth(1);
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
        onSetFont={p.styleActions.setFont}
        onSetAlign={p.styleActions.setAlign}
        onSetVerticalAlign={p.styleActions.setVerticalAlign}
        onSetTextSizing={p.styleActions.setTextSizing}
        onSetTextSize={p.styleActions.setTextSize}
        onAdjustSize={p.styleActions.adjustSize}
      />
    {/if}

    {#if p.cardStyle}
      <SelectionCardControls
        cardStyle={p.cardStyle}
        colorPresets={p.colorPresets}
        hasPreceding={p.textStyle !== null}
        onSetCardFill={p.styleActions.setCardFill}
        onSetCardShape={p.styleActions.setCardShape}
        onSetCardStroke={p.styleActions.setCardStroke}
      />
    {/if}

    {#if p.inkStyle}
      {#if (p.textStyle ?? p.cardStyle) !== null}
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
      <CanvasTooltip label={thinnerStrokeLabel} side="top">
        <Button variant="ghost" aria-label={thinnerStrokeLabel} class="px-1.5" onclick={onThinStroke}>
          <Icon name="minus" class="size-3.5" />
        </Button>
      </CanvasTooltip>
      <span
        data-ink-width-value
        data-mixed={p.inkStyle.base_width === null ? "" : undefined}
        class="ui-trim inline-flex h-7 min-w-7 shrink-0 items-center justify-center px-1 text-xs tabular-nums text-muted-foreground"
      >
        <span>{formatMixedNumber(p.inkStyle.base_width)}</span>
      </span>
      <CanvasTooltip label={thickerStrokeLabel} side="top">
        <Button variant="ghost" aria-label={thickerStrokeLabel} class="px-1.5" onclick={onThickStroke}>
          <Icon name="plus" class="size-3.5" />
        </Button>
      </CanvasTooltip>
    {/if}

    <SelectionStyleSwatches
      isDark={p.isDark ?? false}
      sectionStyle={p.sectionStyle}
      connectorStyle={p.connectorStyle}
      colorPresets={p.colorPresets}
      hasPreceding={p.textStyle !== null || Boolean(p.cardStyle) || p.inkStyle !== null}
      onSetSectionFill={p.styleActions.setSectionFill}
      onSetSectionHidden={p.styleActions.setSectionHidden}
      onSetConnectorColor={p.styleActions.setConnectorColor}
      onAdjustConnectorWidth={p.styleActions.adjustConnectorWidth}
      onSetConnectorCaps={p.styleActions.setConnectorCaps}
      onSetConnectorRouting={p.styleActions.setConnectorRouting}
      onEditConnectorLabel={p.onEditConnectorLabel}
    />

    {#if p.mediaStyle}
      <SelectionMediaControls
        mediaStyle={p.mediaStyle}
        canCrop={p.selectedCount === 1 && p.activeMediaLock !== true}
        hasPreceding={p.textStyle !== null ||
          Boolean(p.cardStyle) ||
          p.inkStyle !== null ||
          p.sectionStyle !== null ||
          p.connectorStyle !== null}
        onSetMediaFrame={p.styleActions.setMediaFrame}
        onSetMediaCropping={p.styleActions.setMediaCropping}
        onResetMediaCrop={p.styleActions.resetMediaCrop}
      />
    {/if}

    {#if p.linkUnfurlStyle}
      <SelectionLinkUnfurlControls
        linkUnfurlStyle={p.linkUnfurlStyle}
        hasPreceding={p.textStyle !== null ||
          Boolean(p.cardStyle) ||
          p.inkStyle !== null ||
          p.sectionStyle !== null ||
          p.connectorStyle !== null ||
          Boolean(p.mediaStyle)}
        onSetLinkUnfurlSize={p.styleActions.setLinkUnfurlSize}
      />
    {/if}

    {#if !p.isEditing && p.hasSelection}
      {#if p.selectedCount >= 2}
        <SelectionAlignControls
          selectedCount={p.selectedCount}
          disabled={!hasUnlockedSelection}
          onRunAction={p.onRunAction}
        />
      {/if}
      {#if p.textStyle !== null || Boolean(p.cardStyle) || p.inkStyle !== null || p.sectionStyle !== null || p.connectorStyle !== null || Boolean(p.mediaStyle) || Boolean(p.linkUnfurlStyle) || p.selectedCount >= 2}
        <Separator />
      {/if}
      <div class="flex shrink-0 items-center gap-0.5">
        {#if canToggleLock}
          <CanvasTooltip label={lockLabel} shortcut={`${shift}L`} side="top">
            <Button
              data-selection-action="toggle_lock"
              variant={isMediaLocked ? "default" : "ghost"}
              aria-pressed={p.activeMediaLock === null ? "mixed" : isMediaLocked}
              aria-label={lockLabel}
              class="px-1.5"
              onclick={() => p.onRunAction("arrange.toggle_lock")}
            >
              {#if isMediaLocked}
                <Icon name="lock-open" class="size-3.5" />
              {:else}
                <Icon name="lock" class="size-3.5" />
              {/if}
            </Button>
          </CanvasTooltip>
        {/if}
        {#if canToggleAspectLock}
          <CanvasTooltip label={aspectLockLabel} side="top">
            <Button
              data-selection-action="toggle_aspect_lock"
              variant={isAspectLocked ? "default" : "ghost"}
              aria-pressed={p.activeAspectLock === null || p.activeAspectLock === undefined ? "mixed" : isAspectLocked}
              aria-label={aspectLockLabel}
              class="px-1.5"
              onclick={() => p.onRunAction("arrange.toggle_aspect_lock")}
            >
              <Icon name="proportions" class="size-3.5" />
            </Button>
          </CanvasTooltip>
        {/if}
        {#each selectionActions as btn (btn.id)}
          {#if btn.gate === undefined || p[btn.gate]}
            {@const isDisabled = btn.gate === undefined && !hasUnlockedSelection}
            <CanvasTooltip
              label={btn.label}
              shortcut={btn.shortcut}
              side="top"
              align={btn.destructive ? "end" : "center"}
              disabled={isDisabled}
            >
              <Button
                variant={btn.destructive ? "ghost-destructive" : "ghost"}
                data-selection-action={btn.action ?? btn.id.replace("arrange.", "")}
                aria-label={btn.label}
                disabled={isDisabled}
                class="px-1.5"
                onclick={() => p.onRunAction(btn.id)}
              >
                <Icon name={btn.icon} class="size-3.5" />
              </Button>
            </CanvasTooltip>
          {/if}
        {/each}
      </div>
    {/if}
  </FloatingBar>
</div>
