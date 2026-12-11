<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Button, FloatingBar } from "@context/ui";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import ToolbarIconButton from "#lib/components/ToolbarIconButton.svelte";

  const {
    zoomPercent,
    isApple,
    onRunAction,
  }: {
    zoomPercent: number;
    isApple: boolean;
    onRunAction: (actionId: string) => void;
  } = $props();

  const copyStore = getCopyStore();
  const zoomResetLabel = $derived(copyText(copyStore, "action.zoom_reset").text);
</script>

<div
  data-pod-plane
  class="pointer-events-none absolute bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] z-20 hidden flex-col items-start gap-2 sm:flex md:bottom-[max(1rem,env(safe-area-inset-bottom))] md:left-[max(1rem,env(safe-area-inset-left))] [@media(max-height:520px)]:bottom-[max(0.5rem,env(safe-area-inset-bottom))]"
>
  <FloatingBar class="shrink-0">
    <ToolbarIconButton
      icon="scan"
      iconClass="size-4"
      size="icon"
      copyId="action.zoom_fit"
      shortcut={isApple ? "⇧1" : "Shift+1"}
      side="top"
      align="start"
      data-zoom-fit
      class="text-muted-foreground hover:text-foreground"
      onclick={() => onRunAction("view.zoom_fit")}
    />
    <CanvasTooltip copyId="action.zoom_reset" shortcut={isApple ? "⌘0" : "Ctrl+0"} side="top" align="start">
      <Button
        variant="ghost"
        aria-label={zoomResetLabel}
        class="min-w-11 tabular-nums text-muted-foreground hover:text-foreground"
        onclick={() => onRunAction("view.zoom_reset")}
      >
        <Copy id="toolbar.zoom_label" params={{ percent: zoomPercent }} />
      </Button>
    </CanvasTooltip>
  </FloatingBar>
</div>
