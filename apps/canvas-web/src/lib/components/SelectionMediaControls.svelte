<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import { Button, Icon, type IconName, Separator } from "@context/ui";
  import type { MediaFrame, MediaStyleView } from "#lib/wasm/bridge";

  interface Props {
    mediaStyle: MediaStyleView;
    canCrop: boolean;
    hasPreceding: boolean;
    onSetMediaFrame: (frame: MediaFrame) => void;
    onSetMediaCropping: (active: boolean) => void;
    onResetMediaCrop: () => void;
  }

  const p: Props = $props();
  const copyStore = getCopyStore();

  const cropLabel = $derived(
    copyText(copyStore, p.mediaStyle.is_cropping ? "media_style.done_cropping" : "media_style.crop").text,
  );
  const resetLabel = $derived(copyText(copyStore, "media_style.reset_crop").text);
  const hasCrop = $derived(p.mediaStyle.is_cropped !== false);

  const frames: { id: MediaFrame; copyId: string; icon: IconName }[] = [
    { id: "none", copyId: "media_style.frame_none", icon: "ban" },
    { id: "subtle", copyId: "media_style.frame_subtle", icon: "square" },
    { id: "photo", copyId: "media_style.frame_photo", icon: "photo-frame" },
  ];
</script>

{#if p.hasPreceding}
  <Separator />
{/if}

<div class="flex shrink-0 items-center gap-0.5" data-media-inspector>
  {#if p.canCrop}
    <CanvasTooltip label={cropLabel} side="top">
      <Button
        data-media-crop
        variant={p.mediaStyle.is_cropping ? "default" : "ghost"}
        aria-pressed={p.mediaStyle.is_cropping}
        aria-label={cropLabel}
        class="px-1.5"
        onclick={() => p.onSetMediaCropping(!p.mediaStyle.is_cropping)}
      >
        <Icon name="crop" class="size-3.5" />
      </Button>
    </CanvasTooltip>
  {/if}
  {#if hasCrop}
    <CanvasTooltip label={resetLabel} side="top">
      <Button data-media-crop-reset variant="ghost" aria-label={resetLabel} class="px-1.5" onclick={p.onResetMediaCrop}>
        <Icon name="rotate-ccw" class="size-3.5" />
      </Button>
    </CanvasTooltip>
  {/if}
  {#if p.canCrop || hasCrop}
    <Separator />
  {/if}
  {#each frames as f (f.id)}
    {@const label = copyText(copyStore, f.copyId).text}
    {@const active = p.mediaStyle.frame === f.id}
    <CanvasTooltip {label} side="top">
      <Button
        data-media-frame={f.id}
        variant={active ? "default" : "ghost"}
        aria-pressed={active}
        aria-label={label}
        class="px-1.5"
        onclick={() => p.onSetMediaFrame(f.id)}
      >
        <Icon name={f.icon} class="size-3.5" />
      </Button>
    </CanvasTooltip>
  {/each}
</div>
