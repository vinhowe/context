<script lang="ts">
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import { Button, Icon, type IconName, Separator } from "@context/ui";

  interface Props {
    selectedCount: number;
    disabled?: boolean;
    onRunAction: (actionId: string) => void;
  }

  interface AlignControl {
    id: string;
    label: string;
    icon: IconName;
    minCount?: number;
  }

  const CONTROLS: readonly AlignControl[] = [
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

  const btnClass = "h-7 w-7 px-0 md:w-auto md:px-1.5";
  const baseDisabled = $derived(Boolean(p.disabled));
</script>

<Separator />
<div class="flex shrink-0 items-center gap-0.5" data-align-controls>
  {#each CONTROLS as ctrl (ctrl.id)}
    {@const isDisabled = baseDisabled || (ctrl.minCount !== undefined && p.selectedCount < ctrl.minCount)}
    <CanvasTooltip label={ctrl.label} side="top" disabled={isDisabled}>
      <Button
        variant="ghost"
        data-selection-action={ctrl.id.replace("arrange.", "")}
        aria-label={ctrl.label}
        disabled={isDisabled}
        class={btnClass}
        onclick={() => p.onRunAction(ctrl.id)}
      >
        <Icon name={ctrl.icon} class="size-3.5" />
      </Button>
    </CanvasTooltip>
  {/each}
</div>
