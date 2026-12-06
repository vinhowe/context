<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  import Copy from "./Copy.svelte";
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";
  import MediaLightboxDialog from "./MediaLightboxDialog.svelte";
  import type { ReviewImageInput } from "./transport.ts";
  import { DEV_BTN } from "./ui-classes.ts";
  import { formatByteSize, formatVideoDuration } from "./video-recorder.ts";

  interface Props {
    previewUrl: string;
    video: ReviewImageInput;
    maxHeightPx: number;
    onRemove: () => void;
    onReplace?: (() => void) | undefined;
  }

  const { previewUrl, video, maxHeightPx, onRemove, onReplace }: Props = $props();
  const copyStore = getCopyStore();
  const removeVideoLabel = $derived(copyText(copyStore, "dev.shot.remove_video_label").text);

  let measuredMs = $state<number | null>(null);
  let expanded = $state(false);

  const durationMs = $derived(video.durationMs ?? measuredMs);
  const sizeLabel = $derived(formatByteSize(video.bytes.byteLength));

  function onLoadedMetadata(e: Event): void {
    const el = e.currentTarget as HTMLVideoElement;
    if (Number.isFinite(el.duration) && el.duration > 0) measuredMs = Math.round(el.duration * 1000);
  }
</script>

<div class="flex flex-col gap-1 rounded-control border border-border bg-muted/40 p-1">
  <div class="flex justify-center overflow-hidden rounded-sm bg-black">
    <video
      src={previewUrl}
      controls
      playsinline
      muted
      preload="metadata"
      class="block w-full max-w-full bg-black object-contain"
      style="max-height: {maxHeightPx}px;"
      onloadedmetadata={onLoadedMetadata}
    ></video>
  </div>
  <div class="flex items-center gap-1.5">
    <span
      class="inline-flex h-4.5 items-center gap-1 rounded-sm bg-destructive/15 px-1.5 text-3xs font-semibold text-destructive"
    >
      <Icon name="video" size={11} />
      <Copy id="dev.capture.video" />
    </span>
    {#if durationMs !== null}
      <span class="text-3xs text-muted-foreground tabular-nums">{formatVideoDuration(durationMs)}</span>
    {/if}
    <span class="text-3xs text-muted-foreground tabular-nums">{sizeLabel}</span>
    <span class="flex-1"></span>
    {#if onReplace}
      <Tooltip label="Re-record this video clip" side="top">
        <button type="button" class={DEV_BTN.mini} onclick={onReplace}><Copy id="dev.shot.retake" /></button>
      </Tooltip>
    {/if}
    <button type="button" class={DEV_BTN.mini} onclick={() => (expanded = true)}><Copy id="dev.shot.expand" /></button>
    <button type="button" class={DEV_BTN.miniDanger} aria-label={removeVideoLabel} onclick={onRemove}>
      <Icon name="x" size={11} strokeWidth={2.2} />
    </button>
  </div>
</div>

<MediaLightboxDialog open={expanded} ariaLabel="Preview recorded area video" onClose={() => (expanded = false)}>
  {#snippet header()}
    <span><Copy id="dev.shot.video_preview_title" params={{ size: sizeLabel }} /></span>
    <button type="button" class={DEV_BTN.miniPrimary} onclick={() => (expanded = false)}>
      <Copy id="dev.shot.done_esc" />
    </button>
  {/snippet}
  <!-- svelte-ignore a11y_media_has_caption (silent area screen recording preview has no audio track) -->
  <video
    src={previewUrl}
    controls
    playsinline
    autoplay
    loop
    class="block w-full max-w-full rounded-control bg-black object-contain"
    style="max-height: {Math.round(window.innerHeight * 0.72)}px;"
  ></video>
</MediaLightboxDialog>
