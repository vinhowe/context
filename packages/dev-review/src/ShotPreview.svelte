<script lang="ts">
  import { assetMimeType, isVideoAssetExt } from "@context/issues/core";
  import { Icon, Tooltip } from "@context/ui";
  import Copy from "./Copy.svelte";
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";
  import ShotCanvas from "./ShotCanvas.svelte";
  import type { NormBox, ShotMode } from "./shot-annotate.ts";
  import type { ReviewImageInput } from "./transport.ts";
  import { DEV_BTN } from "./ui-classes.ts";
  import { formatByteSize, formatVideoDuration } from "./video-recorder.ts";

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
  const copyStore = getCopyStore();
  const removeLabel = $derived(copyText(copyStore, "dev.shot.remove_label").text);
  const removeVideoLabel = $derived(copyText(copyStore, "dev.shot.remove_video_label").text);

  let previewUrl = $state<string | null>(null);
  let expanded = $state(false);
  let measuredMs = $state<number | null>(null);
  let dialogEl: HTMLDialogElement | undefined = $state();

  const isVideo = $derived(isVideoAssetExt(image.ext));
  const durationMs = $derived(image.durationMs ?? measuredMs);
  const sizeLabel = $derived(formatByteSize(image.bytes.byteLength));

  $effect(() => {
    measuredMs = null;
    const mime = assetMimeType(image.ext);
    const url = URL.createObjectURL(new Blob([new Uint8Array(image.bytes)], { type: mime }));
    previewUrl = url;
    return () => URL.revokeObjectURL(url);
  });

  // invariant-ignore: no-unreasoned-effect -- syncs native <dialog> top-layer showModal()/close() with expanded state
  $effect(() => {
    const el = dialogEl;
    if (!expanded || !el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  });

  const addBox = (box: NormBox): void => onBoxesChange([...boxes, box]);
  const undoBox = (): void => {
    if (boxes.length > 0) onBoxesChange(boxes.slice(0, -1));
  };

  function onLoadedMetadata(e: Event): void {
    const el = e.currentTarget as HTMLVideoElement;
    if (Number.isFinite(el.duration) && el.duration > 0) measuredMs = Math.round(el.duration * 1000);
  }

  function onLightboxKey(e: KeyboardEvent): void {
    if (isVideo) return;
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

{#snippet toolBar(inLightbox: boolean)}
  <button type="button" class={DEV_BTN.miniToggle(mode === "highlight")} onclick={() => onModeChange("highlight")}>
    <Copy id="dev.shot.highlight" />
  </button>
  <button type="button" class={DEV_BTN.miniToggle(mode === "crop")} onclick={() => onModeChange("crop")}>
    {inLightbox ? "Crop (c)" : "Crop"}
  </button>
  {#if boxes.length > 0}
    <button type="button" class={DEV_BTN.mini} onclick={undoBox}>{inLightbox ? "Undo (z)" : "Undo"}</button>
    <button type="button" class={DEV_BTN.mini} onclick={() => onBoxesChange([])}><Copy id="dev.shot.clear" /></button>
  {/if}
{/snippet}

{#if previewUrl}
  <div class="flex flex-col gap-1 rounded-control border border-border bg-muted/40 p-1">
    {#if isVideo}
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
        <button type="button" class={DEV_BTN.mini} onclick={() => (expanded = true)}>
          <Copy id="dev.shot.expand" />
        </button>
        <button type="button" class={DEV_BTN.miniDanger} aria-label={removeVideoLabel} onclick={onRemove}>
          <Icon name="x" size={11} />
        </button>
      </div>
    {:else}
      <ShotCanvas {previewUrl} {boxes} {mode} {maxHeightPx} onAddBox={addBox} />
      <div class="flex items-center gap-1">
        {#if boxes.length === 0}
          <span class="pl-1 text-3xs text-muted-foreground"><Copy id="dev.shot.drag_hint" /></span>
        {:else}
          {@render toolBar(false)}
        {/if}
        <span class="flex-1"></span>
        {#if onReplace}
          <Tooltip label="Replace this screenshot" side="top">
            <button type="button" class={DEV_BTN.mini} onclick={onReplace}><Copy id="dev.shot.retake" /></button>
          </Tooltip>
        {/if}
        <button type="button" class={DEV_BTN.mini} onclick={() => (expanded = true)}>
          <Copy id="dev.shot.expand" />
        </button>
        <button type="button" class={DEV_BTN.miniDanger} aria-label={removeLabel} onclick={onRemove}>
          <Icon name="x" size={11} />
        </button>
      </div>
    {/if}
  </div>

  {#if expanded}
    <dialog
      bind:this={dialogEl}
      data-dev-overlay="true"
      data-form-dialog="true"
      aria-label={isVideo ? "Preview recorded area video" : "Highlight screenshot region"}
      class="fixed inset-0 m-0 size-full max-h-none max-w-none border-0 bg-transparent p-6 outline-none open:grid open:place-items-center backdrop:bg-black/75 backdrop:backdrop-blur-xs"
      oncancel={(e) => {
        e.preventDefault();
        expanded = false;
      }}
      onclose={() => (expanded = false)}
      onpointerdown={(e) => {
        if (e.target === dialogEl) expanded = false;
      }}
      onkeydown={(e) => {
        e.stopPropagation();
        onLightboxKey(e);
      }}
    >
      <div
        class="flex max-w-[min(92vw,1100px)] flex-col gap-2.5 rounded-popover border border-border bg-popover p-3 font-sans text-popover-foreground shadow-2xl"
      >
        <div class="flex items-center justify-between gap-2 text-xs">
          {#if isVideo}
            <span><Copy id="dev.shot.video_preview_title" params={{ size: sizeLabel }} /></span>
            <button type="button" class={DEV_BTN.miniPrimary} onclick={() => (expanded = false)}>
              <Copy id="dev.shot.done_esc" />
            </button>
          {:else}
            <span>
              <Copy
                id={boxes.length === 1 ? "dev.shot.lightbox_hint_one" : "dev.shot.lightbox_hint_other"}
                params={{ count: boxes.length }}
              />
            </span>
            <div class="flex items-center gap-1">
              {@render toolBar(true)}
              <button type="button" class={DEV_BTN.miniPrimary} onclick={() => (expanded = false)}>
                <Copy id="dev.shot.done_enter" />
              </button>
            </div>
          {/if}
        </div>
        {#if isVideo}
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
        {:else}
          <ShotCanvas
            {previewUrl}
            {boxes}
            {mode}
            maxHeightPx={Math.round(window.innerHeight * 0.72)}
            onAddBox={addBox}
          />
        {/if}
      </div>
    </dialog>
  {/if}
{/if}
