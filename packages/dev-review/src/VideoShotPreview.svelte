<script lang="ts">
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

<div class="dr-shot-card">
  <div class="dr-video-outer">
    <video
      src={previewUrl}
      controls
      playsinline
      muted
      preload="metadata"
      class="dr-video-el"
      style="max-height: {maxHeightPx}px;"
      onloadedmetadata={onLoadedMetadata}
    ></video>
  </div>
  <div class="dr-shot-bar">
    <span class="dr-video-badge">
      <svg
        viewBox="0 0 24 24"
        width="11"
        height="11"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" />
        <rect x="2" y="6" width="14" height="12" rx="2" />
      </svg>
      <span>Video</span>
    </span>
    {#if durationMs !== null}
      <span class="dr-video-meta">{formatVideoDuration(durationMs)}</span>
    {/if}
    <span class="dr-video-meta">{sizeLabel}</span>
    <span class="dr-shot-spacer"></span>
    {#if onReplace}
      <button type="button" class="dr-sbtn" title="Re-record this video clip" onclick={onReplace}>Retake</button>
    {/if}
    <button type="button" class="dr-sbtn" onclick={() => (expanded = true)}>Expand</button>
    <button type="button" class="dr-sbtn dr-sbtn-rm" aria-label="Remove video" onclick={onRemove}>
      <svg
        viewBox="0 0 24 24"
        width="11"
        height="11"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M18 6 6 18" />
        <path d="m6 6 12 12" />
      </svg>
    </button>
  </div>
</div>

{#if expanded}
  <dialog
    bind:this={lightboxEl}
    data-dev-overlay="true"
    data-form-dialog="true"
    aria-label="Preview recorded area video"
    class="dr-lightbox"
    oncancel={handleCancel}
    onclose={handleNativeClose}
    onpointerdown={handleBackdropPointerDown}
    onkeydown={stopKeyPropagation}
  >
    <div class="dr-lb-card">
      <div class="dr-lb-head">
        <span>Area video preview ({sizeLabel})</span>
        <button type="button" class="dr-sbtn dr-sbtn-done" onclick={() => (expanded = false)}>Done (Esc)</button>
      </div>
      <!-- svelte-ignore a11y_media_has_caption (silent area screen recording preview has no audio track) -->
      <video
        src={previewUrl}
        controls
        playsinline
        autoplay
        loop
        class="dr-video-el dr-video-lg"
        style="max-height: {Math.round(window.innerHeight * 0.72)}px;"
      ></video>
    </div>
  </dialog>
{/if}

<style>
  .dr-shot-card {
    display: flex;
    flex-direction: column;
    gap: 4px;
    border-radius: 7px;
    border: 1px solid #27272a;
    background: #141416;
    padding: 4px;
  }
  .dr-video-outer {
    display: flex;
    justify-content: center;
    background: #09090b;
    border-radius: 5px;
    overflow: hidden;
  }
  .dr-video-el {
    display: block;
    max-width: 100%;
    width: 100%;
    object-fit: contain;
    background: #09090b;
  }
  .dr-video-lg {
    border-radius: 6px;
  }
  .dr-shot-bar,
  .dr-lb-head {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .dr-video-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 5px;
    height: 18px;
    border-radius: 4px;
    background: rgba(239, 68, 68, 0.16);
    color: #fca5a5;
    font-size: 10px;
    font-weight: 600;
  }
  .dr-video-meta {
    font-size: 10px;
    color: #a1a1aa;
    font-variant-numeric: tabular-nums;
  }
  .dr-shot-spacer {
    flex: 1;
  }
  .dr-sbtn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 20px;
    padding: 0 6px;
    border-radius: 4px;
    border: 1px solid #3f3f46;
    background: transparent;
    color: #d4d4d8;
    font-size: 10px;
    cursor: pointer;
  }
  .dr-sbtn:hover {
    background: #27272a;
  }
  .dr-sbtn-done {
    background: #f4f4f5;
    color: #09090b;
    border-color: #f4f4f5;
    font-weight: 600;
  }
  .dr-sbtn-rm:hover {
    color: #f87171;
  }
  .dr-lightbox {
    position: fixed;
    inset: 0;
    margin: 0;
    width: 100%;
    height: 100%;
    max-width: none;
    max-height: none;
    border: 0;
    background: transparent;
    padding: 24px;
    box-sizing: border-box;
    outline: none;
  }
  .dr-lightbox[open] {
    display: grid;
    place-items: center;
  }
  .dr-lightbox::backdrop {
    background: rgba(0, 0, 0, 0.78);
    backdrop-filter: blur(4px);
  }
  .dr-lb-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-width: min(92vw, 1100px);
    border-radius: 12px;
    border: 1px solid #3f3f46;
    background: #09090b;
    padding: 12px;
    color: #f4f4f5;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.6);
  }
  .dr-lb-head {
    justify-content: space-between;
    font-size: 12px;
  }
</style>
