<script lang="ts">
  import { Icon } from "@context/ui";
  import { isVideoAssetExt, type IssueAttachment } from "@context/issues/core";

  const {
    attachment,
    src,
    onOpenImage,
  }: {
    attachment: IssueAttachment;
    src: string;
    onOpenImage?: (() => void) | undefined;
  } = $props();

  const isVideo = $derived(isVideoAssetExt(attachment.ext));
  const label = $derived(attachment.caption ?? `${attachment.sha.slice(0, 8)}.${attachment.ext}`);
</script>

{#if isVideo}
  <div class="overflow-hidden rounded-panel border bg-card">
    <!-- svelte-ignore a11y_media_has_caption (silent dev screen recording attachment has no audio track) -->
    <video {src} controls playsinline preload="metadata" class="max-h-64 w-full bg-black/90 object-contain"></video>
    <div class="flex items-center gap-1.5 border-t px-2.5 py-1 text-[0.6875rem] text-muted-foreground">
      <Icon name="video" class="size-3 shrink-0" />
      <span class="truncate">{label}</span>
    </div>
  </div>
{:else}
  <button
    type="button"
    tabindex={-1}
    class="block w-full cursor-zoom-in overflow-hidden rounded-panel border bg-card text-left transition hover:border-primary"
    onclick={onOpenImage}
  >
    <img {src} alt={label} class="max-h-56 w-full bg-muted/30 object-contain" loading="lazy" />
    {#if attachment.caption}
      <div class="border-t px-2.5 py-1 text-[0.6875rem] text-muted-foreground">{attachment.caption}</div>
    {/if}
  </button>
{/if}
