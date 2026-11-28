<script lang="ts">
  import Check from "@lucide/svelte/icons/check";
  import Link2 from "@lucide/svelte/icons/link-2";
  import type { IssueAttachment } from "@context/issues/core";

  import { nav } from "../keys/nav.svelte";
  import { formatAttachmentCitation } from "../lib/issueAttachments";
  import { issuesStore } from "../lib/issues.svelte";
  import ImageLightbox, { type LightboxItem } from "./ImageLightbox.svelte";

  const {
    issueId,
    attachments,
    onCite,
  }: {
    issueId: string;
    attachments: readonly IssueAttachment[];
    onCite?: ((att: IssueAttachment) => void) | undefined;
  } = $props();

  const lightboxItems = $derived<LightboxItem[]>(
    attachments.map((att) => ({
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
    <h3 class="text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase">
      Attachments ({attachments.length})
    </h3>
    <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {#each attachments as att, idx (`${att.sha}.${att.ext}`)}
        {@const name = `${att.sha}.${att.ext}`}
        <div
          class="group relative overflow-hidden rounded-panel border bg-card transition hover:border-primary"
          data-issue-attachment={name}
        >
          <button
            type="button"
            tabindex={-1}
            class="block w-full cursor-zoom-in text-left"
            onclick={() => (lightboxIndex = idx)}
          >
            <img
              src={issuesStore.assetUrl(att)}
              alt={att.caption ?? `${att.sha.slice(0, 8)}.${att.ext}`}
              class="max-h-56 w-full bg-muted/30 object-contain"
              loading="lazy"
            />
            {#if att.caption}
              <div class="border-t px-2.5 py-1 text-[0.6875rem] text-muted-foreground">{att.caption}</div>
            {/if}
          </button>
          <button
            type="button"
            tabindex={-1}
            data-action="cite-attachment"
            data-attachment-name={name}
            title={onCite ? `Insert ${formatAttachmentCitation(att)}` : `Copy ${formatAttachmentCitation(att)}`}
            onclick={(e) => handleCiteClick(e, att)}
            class="absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-control border bg-popover/90 px-1.5 py-0.5 text-[0.6875rem] font-medium text-foreground opacity-0 shadow-xs backdrop-blur-xs transition group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-accent"
          >
            {#if copiedName === name}
              <Check class="size-3 text-emerald-500" />
              <span>Copied</span>
            {:else}
              <Link2 class="size-3 text-muted-foreground" />
              <span>{onCite ? "Cite" : "Copy link"}</span>
            {/if}
          </button>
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
