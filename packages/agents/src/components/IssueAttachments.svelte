<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  import { isVideoAssetExt, type IssueAttachment } from "@context/issues/core";

  import { nav } from "../keys/nav.svelte";
  import { copy } from "../lib/copy";
  import { formatAttachmentCitation } from "../lib/issueAttachments";
  import { issuesStore } from "../lib/issues.svelte";
  import ImageLightbox, { type LightboxItem } from "./ImageLightbox.svelte";
  import Text from "./Text.svelte";

  const {
    issueId,
    attachments,
    onCite,
  }: {
    issueId: string;
    attachments: readonly IssueAttachment[];
    onCite?: ((att: IssueAttachment) => void) | undefined;
  } = $props();

  const imageAttachments = $derived(attachments.filter((att) => !isVideoAssetExt(att.ext)));
  const lightboxItems = $derived<LightboxItem[]>(
    imageAttachments.map((att) => ({
      src: issuesStore.assetUrl(att),
      label: `${att.sha.slice(0, 8)}.${att.ext}`,
      caption: att.caption,
    })),
  );
  let lightboxIndex = $state<number | null>(null);
  let copiedName = $state<string | null>(null);

  $effect(() => {
    if (issueId) lightboxIndex = null;
  });

  function openImageLightbox(att: IssueAttachment): void {
    const idx = imageAttachments.findIndex((item) => item.sha === att.sha && item.ext === att.ext);
    if (idx >= 0) lightboxIndex = idx;
  }

  function handleCiteClick(event: MouseEvent, att: IssueAttachment): void {
    event.stopPropagation();
    if (onCite) {
      onCite(att);
      return;
    }
    const citation = formatAttachmentCitation(att);
    const name = `${att.sha}.${att.ext}`;
    void navigator.clipboard.writeText(citation).then(
      () => {
        copiedName = name;
        nav.message = "Copied image link";
        setTimeout(() => {
          if (copiedName === name) copiedName = null;
        }, 1400);
      },
      () => {
        nav.message = citation;
      },
    );
  }
</script>

{#if attachments.length > 0}
  <section class="flex flex-col gap-2">
    <h3 class="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
      <Text text={copy("agents.issues.attachments_heading", { count: attachments.length })} />
    </h3>
    <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {#each attachments as att (`${att.sha}.${att.ext}`)}
        {@const name = `${att.sha}.${att.ext}`}
        {@const src = issuesStore.assetUrl(att)}
        {@const isVideo = isVideoAssetExt(att.ext)}
        {@const label = att.caption ?? `${att.sha.slice(0, 8)}.${att.ext}`}
        <div class="group relative" data-issue-attachment={name}>
          {#if isVideo}
            <div class="overflow-hidden rounded-panel border bg-card">
              <!-- svelte-ignore a11y_media_has_caption (silent dev screen recording attachment has no audio track) -->
              <video {src} controls playsinline preload="metadata" class="max-h-64 w-full bg-black/90 object-contain"
              ></video>
              <div class="flex items-center gap-1.5 border-t px-2.5 py-1 text-2xs text-muted-foreground">
                <Icon name="video" class="size-3 shrink-0" />
                <span class="truncate">{label}</span>
              </div>
            </div>
          {:else}
            <button
              type="button"
              tabindex={-1}
              class="block w-full cursor-zoom-in overflow-hidden rounded-panel border bg-card text-left transition hover:border-primary"
              onclick={() => openImageLightbox(att)}
            >
              <img {src} alt={label} class="max-h-56 w-full bg-muted/30 object-contain" loading="lazy" />
              {#if att.caption}
                <div class="border-t px-2.5 py-1 text-2xs text-muted-foreground">{att.caption}</div>
              {/if}
            </button>
            <Tooltip
              label={onCite ? `Insert ${formatAttachmentCitation(att)}` : `Copy ${formatAttachmentCitation(att)}`}
              side="top"
              align="end"
              class="absolute top-1.5 right-1.5"
            >
              <button
                type="button"
                tabindex={-1}
                data-action="cite-attachment"
                data-attachment-name={name}
                onclick={(e) => handleCiteClick(e, att)}
                class="inline-flex items-center gap-1 rounded-control border bg-popover/90 px-1.5 py-0.5 text-2xs font-medium text-foreground opacity-0 shadow-xs backdrop-blur-xs transition group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-accent"
              >
                {#if copiedName === name}
                  <Icon name="check" class="size-3 text-success" />
                  <Text text={copy("agents.issues.copied")} />
                {:else}
                  <Icon name="link" class="size-3 text-muted-foreground" />
                  <span>{onCite ? "Cite" : "Copy link"}</span>
                {/if}
              </button>
            </Tooltip>
          {/if}
        </div>
      {/each}
    </div>
  </section>
{/if}

{#if lightboxIndex !== null && lightboxItems.length > 0}
  <ImageLightbox
    items={lightboxItems}
    index={lightboxIndex}
    onSelect={(next: number) => (lightboxIndex = next)}
    onClose={() => (lightboxIndex = null)}
  />
{/if}
