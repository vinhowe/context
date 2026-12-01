<script lang="ts">
  import { assetMimeType, isVideoAssetExt } from "@context/issues/core";
  import ShotCanvas from "./ShotCanvas.svelte";
  import type { NormBox, ShotMode } from "./shot-annotate.ts";
  import type { ReviewImageInput } from "./transport.ts";
  import VideoShotPreview from "./VideoShotPreview.svelte";

  interface Props {
    image: ReviewImageInput;
    boxes: readonly NormBox[];
    mode: ShotMode;
    maxHeightPx?: number | undefined;
    onBoxesChange: (next: NormBox[]) => void;
    onModeChange: (next: ShotMode) => void;
    onRemove: () => void;
    onReplace?: (() => void) | undefined;
  }

  const { image, boxes, mode, maxHeightPx = 124, onBoxesChange, onModeChange, onRemove, onReplace }: Props = $props();

  let previewUrl = $state<string | null>(null);
  let expanded = $state(false);
  let lightboxEl: HTMLDialogElement | undefined = $state();
  const isVideo = $derived(isVideoAssetExt(image.ext));

  $effect(() => {
    const mime = assetMimeType(image.ext);
    const url = URL.createObjectURL(new Blob([new Uint8Array(image.bytes)], { type: mime }));
    previewUrl = url;
    return () => URL.revokeObjectURL(url);
  });

  $effect(() => {
    const el = lightboxEl;
    if (!expanded || !el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  });

  function addBox(box: NormBox): void {
    onBoxesChange([...boxes, box]);
  }

  function undoBox(): void {
    if (boxes.length > 0) onBoxesChange(boxes.slice(0, -1));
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

  function onLightboxKey(e: KeyboardEvent): void {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      expanded = false;
    } else if (e.key === "z" || e.key === "Backspace") {
      e.preventDefault();
      undoBox();
    } else if (e.key === "c") {
      e.preventDefault();
      onModeChange(mode === "highlight" ? "crop" : "highlight");
    }
  }
</script>

{#if previewUrl && isVideo}
  <VideoShotPreview {previewUrl} video={image} {maxHeightPx} {onRemove} {onReplace} />
{:else if previewUrl}
  <div class="dr-shot-card">
    <ShotCanvas {previewUrl} {boxes} {mode} {maxHeightPx} onAddBox={addBox} />
    <div class="dr-shot-bar">
      {#if boxes.length === 0}
        <span class="dr-shot-hint">Drag on image to highlight</span>
      {:else}
        <button
          type="button"
          class="dr-sbtn {mode === 'highlight' ? 'dr-sbtn-on' : ''}"
          onclick={() => onModeChange("highlight")}
        >
          Highlight
        </button>
        <button
          type="button"
          class="dr-sbtn {mode === 'crop' ? 'dr-sbtn-on' : ''}"
          onclick={() => onModeChange("crop")}
        >
          Crop
        </button>
        <button type="button" class="dr-sbtn" onclick={undoBox}>Undo</button>
        <button type="button" class="dr-sbtn" onclick={() => onBoxesChange([])}>Clear</button>
      {/if}
      <span class="dr-shot-spacer"></span>
      {#if onReplace}
        <button type="button" class="dr-sbtn" title="Replace this screenshot" onclick={onReplace}>Retake</button>
      {/if}
      <button type="button" class="dr-sbtn" onclick={() => (expanded = true)}>Expand</button>
      <button type="button" class="dr-sbtn dr-sbtn-rm" aria-label="Remove screenshot" onclick={onRemove}>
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
{/if}

{#if expanded && previewUrl && !isVideo}
  <dialog
    bind:this={lightboxEl}
    data-dev-overlay="true"
    data-form-dialog="true"
    aria-label="Highlight screenshot region"
    class="dr-lightbox"
    oncancel={handleCancel}
    onclose={handleNativeClose}
    onpointerdown={handleBackdropPointerDown}
    onkeydown={onLightboxKey}
  >
    <div class="dr-lb-card">
      <div class="dr-lb-head">
        <span>Drag to highlight a subset ({boxes.length} {boxes.length === 1 ? "box" : "boxes"})</span>
        <div class="dr-lb-tools">
          <button
            type="button"
            class="dr-sbtn {mode === 'highlight' ? 'dr-sbtn-on' : ''}"
            onclick={() => onModeChange("highlight")}
          >
            Highlight
          </button>
          <button
            type="button"
            class="dr-sbtn {mode === 'crop' ? 'dr-sbtn-on' : ''}"
            onclick={() => onModeChange("crop")}
          >
            Crop (c)
          </button>
          {#if boxes.length > 0}
            <button type="button" class="dr-sbtn" onclick={undoBox}>Undo (z)</button>
            <button type="button" class="dr-sbtn" onclick={() => onBoxesChange([])}>Clear</button>
          {/if}
          <button type="button" class="dr-sbtn dr-sbtn-done" onclick={() => (expanded = false)}>Done (Enter)</button>
        </div>
      </div>
      <ShotCanvas {previewUrl} {boxes} {mode} maxHeightPx={Math.round(window.innerHeight * 0.72)} onAddBox={addBox} />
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
  .dr-shot-bar,
  .dr-lb-head,
  .dr-lb-tools {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .dr-shot-hint {
    font-size: 10px;
    color: #a1a1aa;
    padding-left: 4px;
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
  .dr-sbtn-on,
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
