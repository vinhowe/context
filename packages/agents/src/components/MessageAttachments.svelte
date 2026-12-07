<script lang="ts">
  import { Icon } from "@context/ui";
  import { SvelteSet } from "svelte/reactivity";

  import { copy } from "../lib/copy";
  import { assetUrlState, type ChatAttachment, type EnvironmentId } from "../lib/t3";
  import ImageLightbox from "./ImageLightbox.svelte";
  import Text from "./Text.svelte";

  const {
    attachments,
    environmentId,
  }: {
    attachments: readonly ChatAttachment[];
    environmentId: EnvironmentId;
  } = $props();

  const failedIds = new SvelteSet<string>();
  let lightboxIndex = $state<number | null>(null);

  const isImage = (att: ChatAttachment) => att.type === "image" || att.mimeType.toLowerCase().startsWith("image/");

  const resolvedImages = $derived(
    attachments.filter(isImage).map((att) => ({
      attachment: att,
      state: assetUrlState(environmentId, {
        _tag: "attachment",
        attachmentId: att.id,
        fileName: att.name,
        mimeType: att.mimeType,
        disposition: "inline",
      }),
    })),
  );

  const files = $derived(attachments.filter((att) => !isImage(att)));

  const lightboxItems = $derived<{ readonly src: string; readonly label: string }[]>(
    resolvedImages.flatMap(({ attachment, state }) =>
      state._tag === "Success" && !failedIds.has(attachment.id) ? [{ src: state.url, label: attachment.name }] : [],
    ),
  );

  function openLightbox(url: string): void {
    const idx = lightboxItems.findIndex((item) => item.src === url);
    if (idx >= 0) lightboxIndex = idx;
  }
</script>

{#if resolvedImages.length > 0}
  <div class="mt-2 flex flex-wrap gap-2 first:mt-0">
    {#each resolvedImages as { attachment, state } (attachment.id)}
      {#if state._tag === "Success" && !failedIds.has(attachment.id)}
        <button
          type="button"
          tabindex={-1}
          class="overflow-hidden rounded-control border bg-card transition-opacity hover:opacity-90"
          onclick={() => openLightbox(state.url)}
        >
          <img
            src={state.url}
            alt={attachment.name}
            loading="lazy"
            decoding="async"
            class="block max-h-56 max-w-full cursor-zoom-in object-contain"
            onerror={() => failedIds.add(attachment.id)}
          />
        </button>
      {:else if state._tag === "Failure" || failedIds.has(attachment.id)}
        <span
          class="inline-flex items-center gap-1.5 rounded-control border bg-muted/40 px-2 py-1 text-xs text-muted-foreground"
        >
          <Text text={copy("agents.item.image_unavailable")} />: {attachment.name}
        </span>
      {:else}
        <span
          class="inline-flex animate-pulse motion-reduce:animate-none items-center gap-1.5 rounded-control border bg-muted/40 px-2 py-1 text-xs text-muted-foreground"
        >
          <Text text={copy("agents.item.image_loading")} />
        </span>
      {/if}
    {/each}
  </div>
{/if}

{#if files.length > 0}
  <div class="mt-1.5 flex flex-wrap gap-1.5 first:mt-0">
    {#each files as file (file.id)}
      <span
        class="inline-flex items-center gap-1 rounded-control border bg-background/60 px-2 py-0.5 text-2xs text-muted-foreground"
      >
        <Icon name="paperclip" class="size-3 shrink-0" />
        <span class="max-w-48 truncate">{file.name}</span>
      </span>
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
