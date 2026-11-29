<script lang="ts">
  import ImageIcon from "@lucide/svelte/icons/image";
  import X from "@lucide/svelte/icons/x";

  import { formatAttachmentCitation, type AttachmentCandidate } from "../lib/issueAttachments";

  const {
    chips,
    baseUrl,
    onCite,
    onRemovePending,
  }: {
    chips: readonly AttachmentCandidate[];
    baseUrl: string;
    onCite: (item: AttachmentCandidate) => void;
    onRemovePending?: ((name: string) => void) | undefined;
  } = $props();

  function thumbUrl(item: AttachmentCandidate): string {
    if (item.previewUrl) return item.previewUrl;
    const cleanBase = baseUrl.trim().replace(/\/+$/, "");
    return `${cleanBase}/issues/assets/${item.name}`;
  }
</script>

{#if chips.length > 0}
  <div class="flex flex-wrap items-center gap-1.5" data-attachment-cite-strip="true">
    <span class="inline-flex items-center gap-1 text-[0.6875rem] text-muted-foreground">
      <ImageIcon class="size-3 shrink-0" />
      <span>Cite</span>
    </span>
    {#each chips as chip (chip.name)}
      <div class="inline-flex items-center rounded-control border bg-muted/40 transition-colors hover:border-ring">
        <button
          type="button"
          tabindex={-1}
          data-attachment-chip={chip.name}
          title={`Insert ${formatAttachmentCitation(chip)}`}
          onclick={() => onCite(chip)}
          class="inline-flex items-center gap-1.5 px-1.5 py-0.5 text-[0.6875rem] text-foreground hover:text-primary"
        >
          <img
            src={thumbUrl(chip)}
            alt=""
            class="size-4 shrink-0 rounded-xs border bg-background object-cover"
            loading="lazy"
          />
          <span class="max-w-28 truncate">{chip.label}</span>
        </button>
        {#if chip.source === "pending" && onRemovePending}
          <button
            type="button"
            tabindex={-1}
            aria-label={`Remove ${chip.label}`}
            title="Remove pasted attachment"
            onclick={() => onRemovePending(chip.name)}
            class="border-l px-1 py-0.5 text-muted-foreground hover:text-destructive"
          >
            <X class="size-2.5" />
          </button>
        {/if}
      </div>
    {/each}
  </div>
{/if}
