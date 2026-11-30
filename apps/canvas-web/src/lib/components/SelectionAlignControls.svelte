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
  import Button from "#lib/components/ui/button/Button.svelte";
  import Separator from "#lib/components/ui/separator/Separator.svelte";

  interface Props {
    selectedCount: number;
    disabled?: boolean;
    onRunAction: (actionId: string) => void;
  }

  const p: Props = $props();

  const btnClass = "h-8 w-8 px-0 md:h-7 md:w-auto md:px-1.5";
</script>

<Separator class="hidden md:block" />
<div class="flex items-center gap-0.5" data-align-controls>
  <Button
    data-selection-action="align_left"
    title="Align Left"
    disabled={Boolean(p.disabled)}
    class={btnClass}
    onclick={() => p.onRunAction("arrange.align_left")}
  >
    <AlignStartVertical class="size-3.5" />
  </Button>
  <Button
    data-selection-action="align_center"
    title="Align Horizontal Centers"
    disabled={Boolean(p.disabled)}
    class={btnClass}
    onclick={() => p.onRunAction("arrange.align_center")}
  >
    <AlignCenterVertical class="size-3.5" />
  </Button>
  <Button
    data-selection-action="align_right"
    title="Align Right"
    disabled={Boolean(p.disabled)}
    class={btnClass}
    onclick={() => p.onRunAction("arrange.align_right")}
  >
    <AlignEndVertical class="size-3.5" />
  </Button>
  <Button
    data-selection-action="align_top"
    title="Align Top"
    disabled={Boolean(p.disabled)}
    class={btnClass}
    onclick={() => p.onRunAction("arrange.align_top")}
  >
    <AlignStartHorizontal class="size-3.5" />
  </Button>
  <Button
    data-selection-action="align_middle"
    title="Align Vertical Centers"
    disabled={Boolean(p.disabled)}
    class={btnClass}
    onclick={() => p.onRunAction("arrange.align_middle")}
  >
    <AlignCenterHorizontal class="size-3.5" />
  </Button>
  <Button
    data-selection-action="align_bottom"
    title="Align Bottom"
    disabled={Boolean(p.disabled)}
    class={btnClass}
    onclick={() => p.onRunAction("arrange.align_bottom")}
  >
    <AlignEndHorizontal class="size-3.5" />
  </Button>
  <Button
    data-selection-action="distribute_horizontal"
    title="Distribute Horizontally"
    disabled={Boolean(p.disabled) || p.selectedCount < 3}
    class={btnClass}
    onclick={() => p.onRunAction("arrange.distribute_horizontal")}
  >
    <AlignHorizontalDistributeCenter class="size-3.5" />
  </Button>
  <Button
    data-selection-action="distribute_vertical"
    title="Distribute Vertically"
    disabled={Boolean(p.disabled) || p.selectedCount < 3}
    class={btnClass}
    onclick={() => p.onRunAction("arrange.distribute_vertical")}
  >
    <AlignVerticalDistributeCenter class="size-3.5" />
  </Button>
</div>
