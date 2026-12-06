<script lang="ts">
  import { assetMimeType, isVideoAssetExt } from "@context/issues/core";
  import { Icon, Tooltip } from "@context/ui";
  import Copy from "./Copy.svelte";
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";
  import MediaLightboxDialog from "./MediaLightboxDialog.svelte";
  import ShotCanvas from "./ShotCanvas.svelte";
  import type { NormBox, ShotMode } from "./shot-annotate.ts";
  import type { ReviewImageInput } from "./transport.ts";
  import { DEV_BTN } from "./ui-classes.ts";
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
  const copyStore = getCopyStore();
  const removeLabel = $derived(copyText(copyStore, "dev.shot.remove_label").text);

  let previewUrl = $state<string | null>(null);
  let expanded = $state(false);
  const isVideo = $derived(isVideoAssetExt(image.ext));

  $effect(() => {
    const mime = assetMimeType(image.ext);
    const url = URL.createObjectURL(new Blob([new Uint8Array(image.bytes)], { type: mime }));
    previewUrl = url;
    return () => URL.revokeObjectURL(url);
  });

  const addBox = (box: NormBox): void => onBoxesChange([...boxes, box]);
  const undoBox = (): void => {
    if (boxes.length > 0) onBoxesChange(boxes.slice(0, -1));
  };

  function onLightboxKey(e: KeyboardEvent): void {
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

{#if previewUrl && isVideo}
  <VideoShotPreview {previewUrl} video={image} {maxHeightPx} {onRemove} {onReplace} />
{:else if previewUrl}
  <div class="flex flex-col gap-1 rounded-control border border-border bg-muted/40 p-1">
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
        <Icon name="x" size={11} strokeWidth={2.2} />
      </button>
    </div>
  </div>
{/if}

{#if previewUrl && !isVideo}
  <MediaLightboxDialog
    open={expanded}
    ariaLabel="Highlight screenshot region"
    onClose={() => (expanded = false)}
    onKeyDown={onLightboxKey}
  >
    {#snippet header()}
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
    {/snippet}
    <ShotCanvas {previewUrl} {boxes} {mode} maxHeightPx={Math.round(window.innerHeight * 0.72)} onAddBox={addBox} />
  </MediaLightboxDialog>
{/if}
