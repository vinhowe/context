<script lang="ts">
  import {
    AlignCenterHorizontal,
    AlignCenterVertical,
    AlignEndHorizontal,
    AlignEndVertical,
    AlignHorizontalDistributeCenter,
    AlignStartHorizontal,
    AlignStartVertical,
    AlignVerticalDistributeCenter,
  } from "@lucide/svelte";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import { Button, Separator } from "@context/ui";

  interface Props {
    selectedCount: number;
    disabled?: boolean;
    onRunAction: (actionId: string) => void;
  }

  const p: Props = $props();

  const btnClass = "h-7 w-7 px-0 md:w-auto md:px-1.5";
  const isDistributeDisabled = $derived(Boolean(p.disabled) || p.selectedCount < 3);
</script>

<Separator />
<div class="flex shrink-0 items-center gap-0.5" data-align-controls>
  <CanvasTooltip label="Align Left" side="top" disabled={Boolean(p.disabled)}>
    <Button
      variant="ghost"
      data-selection-action="align_left"
      aria-label="Align Left"
      disabled={Boolean(p.disabled)}
      class={btnClass}
      onclick={() => p.onRunAction("arrange.align_left")}
    >
      <AlignStartVertical class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label="Align Horizontal Centers" side="top" disabled={Boolean(p.disabled)}>
    <Button
      variant="ghost"
      data-selection-action="align_center"
      aria-label="Align Horizontal Centers"
      disabled={Boolean(p.disabled)}
      class={btnClass}
      onclick={() => p.onRunAction("arrange.align_center")}
    >
      <AlignCenterVertical class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label="Align Right" side="top" disabled={Boolean(p.disabled)}>
    <Button
      variant="ghost"
      data-selection-action="align_right"
      aria-label="Align Right"
      disabled={Boolean(p.disabled)}
      class={btnClass}
      onclick={() => p.onRunAction("arrange.align_right")}
    >
      <AlignEndVertical class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label="Align Top" side="top" disabled={Boolean(p.disabled)}>
    <Button
      variant="ghost"
      data-selection-action="align_top"
      aria-label="Align Top"
      disabled={Boolean(p.disabled)}
      class={btnClass}
      onclick={() => p.onRunAction("arrange.align_top")}
    >
      <AlignStartHorizontal class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label="Align Vertical Centers" side="top" disabled={Boolean(p.disabled)}>
    <Button
      variant="ghost"
      data-selection-action="align_middle"
      aria-label="Align Vertical Centers"
      disabled={Boolean(p.disabled)}
      class={btnClass}
      onclick={() => p.onRunAction("arrange.align_middle")}
    >
      <AlignCenterHorizontal class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label="Align Bottom" side="top" disabled={Boolean(p.disabled)}>
    <Button
      variant="ghost"
      data-selection-action="align_bottom"
      aria-label="Align Bottom"
      disabled={Boolean(p.disabled)}
      class={btnClass}
      onclick={() => p.onRunAction("arrange.align_bottom")}
    >
      <AlignEndHorizontal class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label="Distribute Horizontally" side="top" disabled={isDistributeDisabled}>
    <Button
      variant="ghost"
      data-selection-action="distribute_horizontal"
      aria-label="Distribute Horizontally"
      disabled={isDistributeDisabled}
      class={btnClass}
      onclick={() => p.onRunAction("arrange.distribute_horizontal")}
    >
      <AlignHorizontalDistributeCenter class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label="Distribute Vertically" side="top" disabled={isDistributeDisabled}>
    <Button
      variant="ghost"
      data-selection-action="distribute_vertical"
      aria-label="Distribute Vertically"
      disabled={isDistributeDisabled}
      class={btnClass}
      onclick={() => p.onRunAction("arrange.distribute_vertical")}
    >
      <AlignVerticalDistributeCenter class="size-3.5" />
    </Button>
  </CanvasTooltip>
</div>
