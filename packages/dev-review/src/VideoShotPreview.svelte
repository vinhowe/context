<script lang="ts">
  import { Icon } from "@context/ui";
  import type { ReviewImageInput } from "./transport.ts";
  import { formatByteSize, formatVideoDuration } from "./video-recorder.ts";

  interface Props {
    previewUrl: string;
    video: ReviewImageInput;
    maxHeightPx: number;
    onRemove: () => void;
    onReplace?: (() => void) | undefined;
  }

  const { previewUrl, video, maxHeightPx, onRemove, onReplace }: Props = $props();

  let measuredMs = $state<number | null>(null);
  let expanded = $state(false);
  let lightboxEl: HTMLDialogElement | undefined = $state();

  const durationMs = $derived(video.durationMs ?? measuredMs);
  const sizeLabel = $derived(formatByteSize(video.bytes.byteLength));

  $effect(() => {
    const el = lightboxEl;
    if (!expanded || !el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  });

  function onLoadedMetadata(e: Event): void {
    const el = e.currentTarget as HTMLVideoElement;
    if (Number.isFinite(el.duration) && el.duration > 0) {
      measuredMs = Math.round(el.duration * 1000);
    }
  }

  function handleCancel(e: Event): void {
    e.preventDefault();
    expanded = false;
  }

  function handleNativeClose(): void {
    if (expanded) expanded = false;
  }

  function handleBackdropPointerDown(e: PointerEvent): void {
    if (e.target === lightboxEl) expanded = false;
  }

  function stopKeyPropagation(e: KeyboardEvent): void {
    e.stopPropagation();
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
      <span>Video</span>
    </span>
    {#if durationMs !== null}
      <span class="text-3xs text-muted-foreground tabular-nums">{formatVideoDuration(durationMs)}</span>
    {/if}
    <span class="text-3xs text-muted-foreground tabular-nums">{sizeLabel}</span>
    <span class="flex-1"></span>
    {#if onReplace}
      <button
        type="button"
        class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border border-border bg-transparent px-1.5 text-3xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        title="Re-record this video clip"
        onclick={onReplace}
      >
        Retake
      </button>
    {/if}
    <button
      type="button"
      class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border border-border bg-transparent px-1.5 text-3xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
      onclick={() => (expanded = true)}
    >
      Expand
    </button>
    <button
      type="button"
      class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border border-border bg-transparent px-1.5 text-3xs text-muted-foreground hover:bg-accent hover:text-destructive"
      aria-label="Remove video"
      onclick={onRemove}
    >
      <Icon name="x" size={11} strokeWidth={2.2} />
    </button>
  </div>
</div>

{#if expanded}
  <dialog
    bind:this={lightboxEl}
    data-dev-overlay="true"
    data-form-dialog="true"
    aria-label="Preview recorded area video"
    class="fixed inset-0 m-0 size-full max-h-none max-w-none border-0 bg-transparent p-6 outline-none open:grid open:place-items-center backdrop:bg-black/75 backdrop:backdrop-blur-xs"
    oncancel={handleCancel}
    onclose={handleNativeClose}
    onpointerdown={handleBackdropPointerDown}
    onkeydown={stopKeyPropagation}
  >
    <div
      class="flex max-w-[min(92vw,1100px)] flex-col gap-2.5 rounded-popover border border-border bg-popover p-3 font-sans text-popover-foreground shadow-2xl"
    >
      <div class="flex items-center justify-between gap-2 text-xs">
        <span>Area video preview ({sizeLabel})</span>
        <button
          type="button"
          class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border border-primary bg-primary px-1.5 text-3xs font-semibold text-primary-foreground hover:bg-primary/90"
          onclick={() => (expanded = false)}
        >
          Done (Esc)
        </button>
      </div>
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
    </div>
  </dialog>
{/if}
