<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";

  import { copy } from "../lib/copy";
  import { formatAttachmentCitation, type AttachmentCandidate } from "../lib/issueAttachments";
  import Text from "./Text.svelte";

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
    <span class="inline-flex items-center gap-1 text-2xs text-muted-foreground">
      <Icon name="image" class="size-3 shrink-0" />
      <Text text={copy("agents.issues.cite")} />
    </span>
    {#each chips as chip (chip.name)}
      <div class="inline-flex items-center rounded-control border bg-muted/40 transition-colors hover:border-ring">
        <Tooltip label={`Insert ${formatAttachmentCitation(chip)}`} side="top">
          <button
            type="button"
            tabindex={-1}
            data-attachment-chip={chip.name}
            onclick={() => onCite(chip)}
            class="inline-flex items-center gap-1.5 px-1.5 py-0.5 text-2xs text-foreground hover:text-primary"
          >
            <img
              src={thumbUrl(chip)}
              alt=""
              class="size-4 shrink-0 rounded-xs border bg-background object-cover"
              loading="lazy"
            />
            <span class="max-w-28 truncate">{chip.label}</span>
          </button>
        </Tooltip>
        {#if chip.source === "pending" && onRemovePending}
          <Tooltip label="Remove pasted attachment" side="top">
            <button
              type="button"
              tabindex={-1}
              aria-label={`Remove ${chip.label}`}
              onclick={() => onRemovePending(chip.name)}
              class="border-l px-1 py-0.5 text-muted-foreground hover:text-destructive"
            >
              <Icon name="x" class="size-2.5" />
            </button>
          </Tooltip>
        {/if}
      </div>
    {/each}
  </div>
{/if}
