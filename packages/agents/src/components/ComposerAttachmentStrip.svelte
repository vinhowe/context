<script lang="ts">
  import { Icon, Tooltip, cn } from "@context/ui";

  import { formatBytes, type ComposerAttachmentItem } from "../lib/composerAttachments.svelte";
  import { copy, plain } from "../lib/copy";
  import ImageLightbox from "./ImageLightbox.svelte";

  const {
    items,
    onRemove,
    onRetry,
  }: {
    items: readonly ComposerAttachmentItem[];
    onRemove: (id: string) => void;
    onRetry: (id: string) => void;
  } = $props();

  let lightboxIndex = $state<number | null>(null);

  const lightboxItems = $derived<{ readonly src: string; readonly label: string }[]>(
    items.flatMap((item) => (item.previewUrl ? [{ src: item.previewUrl, label: item.name }] : [])),
  );

  function openPreview(previewUrl: string): void {
    const idx = lightboxItems.findIndex((entry) => entry.src === previewUrl);
    if (idx >= 0) lightboxIndex = idx;
  }
</script>

{#if items.length > 0}
  <div class="flex flex-wrap items-center gap-1.5" data-composer-attachments>
    {#each items as item (item.id)}
      {#if item.previewUrl}
        {@const previewUrl = item.previewUrl}
        <div
          class={cn(
            "group relative size-12 shrink-0 overflow-hidden rounded-control border bg-card",
            item.status === "failed" && "border-destructive",
          )}
          data-composer-attachment={item.status}
        >
          <Tooltip
            label={item.error ?? `${item.name} (${formatBytes(item.sizeBytes)})`}
            side="top"
            class="block size-full"
          >
            <button
              type="button"
              tabindex={-1}
              aria-label={item.name}
              class="block size-full cursor-zoom-in"
              onclick={() => openPreview(previewUrl)}
            >
              <img
                src={previewUrl}
                alt={item.name}
                class={cn("size-full object-cover", item.status !== "ready" && "opacity-50")}
              />
            </button>
          </Tooltip>
          {#if item.status === "uploading"}
            <span
              class="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/40 text-foreground"
              aria-label={plain(copy("agents.composer.uploading"))}
            >
              <Icon name="loader" class="size-3.5 animate-spin motion-reduce:animate-none" />
            </span>
          {:else if item.status === "failed"}
            <Tooltip
              label={item.error ?? plain(copy("agents.composer.retry_upload"))}
              side="top"
              class="absolute inset-0"
            >
              <button
                type="button"
                tabindex={-1}
                aria-label={plain(copy("agents.composer.retry_upload"))}
                data-action="retry-attachment"
                onclick={() => onRetry(item.id)}
                class="flex size-full items-center justify-center bg-background/70 text-destructive hover:bg-background/85"
              >
                <Icon name="rotate-ccw" class="size-3.5" />
              </button>
            </Tooltip>
          {/if}
          <Tooltip
            label={plain(copy("agents.composer.remove_attachment"))}
            side="top"
            class="absolute top-0.5 right-0.5 z-10"
          >
            <button
              type="button"
              tabindex={-1}
              aria-label={plain(copy("agents.composer.remove_attachment"))}
              data-action="remove-attachment"
              onclick={() => onRemove(item.id)}
              class="flex size-4 cursor-pointer items-center justify-center rounded-xs border border-border/60 bg-background/90 text-foreground/80 shadow-xs hover:text-destructive"
            >
              <Icon name="x" class="size-2.5" />
            </button>
          </Tooltip>
        </div>
      {:else}
        <div
          class={cn(
            "inline-flex max-w-52 items-center gap-1.5 rounded-control border bg-muted/40 px-2 py-1 text-2xs text-foreground",
            item.status === "failed" && "border-destructive text-destructive",
          )}
          data-composer-attachment={item.status}
        >
          {#if item.status === "uploading"}
            <Icon name="loader" class="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
          {:else if item.status === "failed"}
            <Tooltip label={item.error ?? plain(copy("agents.composer.retry_upload"))} side="top">
              <button
                type="button"
                tabindex={-1}
                aria-label={plain(copy("agents.composer.retry_upload"))}
                data-action="retry-attachment"
                onclick={() => onRetry(item.id)}
                class="flex shrink-0 items-center text-destructive hover:opacity-80"
              >
                <Icon name="rotate-ccw" class="size-3" />
              </button>
            </Tooltip>
          {:else}
            <Icon name="paperclip" class="size-3 shrink-0 text-muted-foreground" />
          {/if}
          <span class="min-w-0 truncate">{item.name}</span>
          <span class="shrink-0 text-3xs text-muted-foreground tabular-nums">{formatBytes(item.sizeBytes)}</span>
          <Tooltip label={plain(copy("agents.composer.remove_attachment"))} side="top">
            <button
              type="button"
              tabindex={-1}
              aria-label={plain(copy("agents.composer.remove_attachment"))}
              data-action="remove-attachment"
              onclick={() => onRemove(item.id)}
              class="flex shrink-0 items-center text-muted-foreground hover:text-destructive"
            >
              <Icon name="x" class="size-2.5" />
            </button>
          </Tooltip>
        </div>
      {/if}
    {/each}
  </div>
{/if}

{#if lightboxIndex !== null}
  <ImageLightbox
    items={lightboxItems}
    index={lightboxIndex}
    onSelect={(next: number) => {
      lightboxIndex = next;
    }}
    onClose={() => (lightboxIndex = null)}
  />
{/if}
