<script lang="ts">
  import { FloatingSurface, Kbd, cn } from "@context/ui";
  import type { AttachmentCandidate } from "../lib/issueAttachments";

  const {
    candidates,
    index,
    position,
    baseUrl,
    onHover,
    onSelect,
  }: {
    candidates: readonly AttachmentCandidate[];
    index: number;
    position: { readonly left: number; readonly top: number };
    baseUrl: string;
    onHover: (next: number) => void;
    onSelect: (item: AttachmentCandidate) => void;
  } = $props();

  function thumbUrl(item: AttachmentCandidate): string {
    if (item.previewUrl) return item.previewUrl;
    const cleanBase = baseUrl.trim().replace(/\/+$/, "");
    return `${cleanBase}/issues/assets/${item.name}`;
  }

  function sourceBadge(item: AttachmentCandidate): string {
    if (item.source === "pending") return "pasted";
    if (item.source === "current") return "this issue";
    return item.issueId ?? "other";
  }
</script>

{#if candidates.length > 0}
  <FloatingSurface
    kind="menu"
    role="listbox"
    aria-label="Cite image attachment"
    data-attachment-cite-picker="true"
    style={`left: ${String(position.left)}px; top: ${String(position.top)}px;`}
    class="absolute z-30 mt-1 max-h-64 w-72 overflow-y-auto text-xs"
  >
    {#each candidates as item, idx (item.name)}
      <button
        type="button"
        role="option"
        tabindex={-1}
        aria-selected={idx === index}
        data-attachment-cite-option={item.name}
        title={item.issueTitle ? `${item.label} (${item.issueId}: ${item.issueTitle})` : item.label}
        onpointerenter={() => onHover(idx)}
        onpointerdown={(event) => {
          event.preventDefault();
          onSelect(item);
        }}
        class={cn(
          "flex w-full items-center gap-2 rounded-control px-1.5 py-1 text-left transition-colors",
          idx === index ? "bg-pod-hover text-foreground" : "text-foreground hover:bg-pod-hover",
        )}
      >
        <img
          src={thumbUrl(item)}
          alt=""
          class="size-7 shrink-0 rounded-xs border bg-muted/40 object-cover"
          loading="lazy"
        />
        <div class="min-w-0 flex-1">
          <div class="truncate font-medium">{item.label}</div>
          {#if item.source === "other" && item.issueTitle}
            <div class="truncate text-[0.625rem] text-muted-foreground">{item.issueTitle}</div>
          {/if}
        </div>
        <span
          class={cn(
            "shrink-0 rounded-sm px-1.5 py-0.5 text-[0.625rem]",
            item.source === "current"
              ? "bg-primary/15 text-primary"
              : item.source === "pending"
                ? "bg-success/15 text-success"
                : "bg-muted font-mono text-muted-foreground",
          )}
        >
          {sourceBadge(item)}
        </span>
      </button>
    {/each}
    <div
      class="mt-1 flex items-center justify-between gap-2 border-t border-pod-border px-2 pt-1 text-[0.625rem] text-muted-foreground"
    >
      <span class="flex items-center gap-1"><Kbd>Tab</Kbd> cite</span>
      <span class="flex items-center gap-1"><Kbd>Esc</Kbd> dismiss</span>
    </div>
  </FloatingSurface>
{/if}
