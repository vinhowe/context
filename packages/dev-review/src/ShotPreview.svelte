<script lang="ts">
  import { assetMimeType, isVideoAssetExt } from "@context/issues/core";
  import { Icon } from "@context/ui";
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
  <div class="flex flex-col gap-1 rounded-control border border-border bg-muted/40 p-1">
    <ShotCanvas {previewUrl} {boxes} {mode} {maxHeightPx} onAddBox={addBox} />
    <div class="flex items-center gap-1">
      {#if boxes.length === 0}
        <span class="pl-1 text-3xs text-muted-foreground">Drag on image to highlight</span>
      {:else}
        <button
          type="button"
          class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border px-1.5 text-3xs {mode ===
          'highlight'
            ? 'border-primary bg-primary font-semibold text-primary-foreground'
            : 'border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground'}"
          onclick={() => onModeChange("highlight")}
        >
          Highlight
        </button>
        <button
          type="button"
          class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border px-1.5 text-3xs {mode ===
          'crop'
            ? 'border-primary bg-primary font-semibold text-primary-foreground'
            : 'border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground'}"
          onclick={() => onModeChange("crop")}
        >
          Crop
        </button>
        <button
          type="button"
          class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border border-border bg-transparent px-1.5 text-3xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          onclick={undoBox}
        >
          Undo
        </button>
        <button
          type="button"
          class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border border-border bg-transparent px-1.5 text-3xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          onclick={() => onBoxesChange([])}
        >
          Clear
        </button>
      {/if}
      <span class="flex-1"></span>
      {#if onReplace}
        <button
          type="button"
          class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border border-border bg-transparent px-1.5 text-3xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          title="Replace this screenshot"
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
        aria-label="Remove screenshot"
        onclick={onRemove}
      >
        <Icon name="x" size={11} strokeWidth={2.2} />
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
    class="fixed inset-0 m-0 size-full max-h-none max-w-none border-0 bg-transparent p-6 outline-none open:grid open:place-items-center backdrop:bg-black/75 backdrop:backdrop-blur-xs"
    oncancel={handleCancel}
    onclose={handleNativeClose}
    onpointerdown={handleBackdropPointerDown}
    onkeydown={onLightboxKey}
  >
    <div
      class="flex max-w-[min(92vw,1100px)] flex-col gap-2.5 rounded-popover border border-border bg-popover p-3 font-sans text-popover-foreground shadow-2xl"
    >
      <div class="flex items-center justify-between gap-2 text-xs">
        <span>Drag to highlight a subset ({boxes.length} {boxes.length === 1 ? "box" : "boxes"})</span>
        <div class="flex items-center gap-1">
          <button
            type="button"
            class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border px-1.5 text-3xs {mode ===
            'highlight'
              ? 'border-primary bg-primary font-semibold text-primary-foreground'
              : 'border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground'}"
            onclick={() => onModeChange("highlight")}
          >
            Highlight
          </button>
          <button
            type="button"
            class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border px-1.5 text-3xs {mode ===
            'crop'
              ? 'border-primary bg-primary font-semibold text-primary-foreground'
              : 'border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground'}"
            onclick={() => onModeChange("crop")}
          >
            Crop (c)
          </button>
          {#if boxes.length > 0}
            <button
              type="button"
              class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border border-border bg-transparent px-1.5 text-3xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              onclick={undoBox}
            >
              Undo (z)
            </button>
            <button
              type="button"
              class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border border-border bg-transparent px-1.5 text-3xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              onclick={() => onBoxesChange([])}
            >
              Clear
            </button>
          {/if}
          <button
            type="button"
            class="inline-flex h-5 cursor-pointer items-center justify-center rounded-sm border border-primary bg-primary px-1.5 text-3xs font-semibold text-primary-foreground hover:bg-primary/90"
            onclick={() => (expanded = false)}
          >
            Done (Enter)
          </button>
        </div>
      </div>
      <ShotCanvas {previewUrl} {boxes} {mode} maxHeightPx={Math.round(window.innerHeight * 0.72)} onAddBox={addBox} />
    </div>
  </dialog>
{/if}
