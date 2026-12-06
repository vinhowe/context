<script lang="ts">
  import { assetMimeType, isVideoAssetExt } from "@context/issues/core";
  import { Icon, Tooltip } from "@context/ui";
  import { onDestroy } from "svelte";
  import Copy from "./Copy.svelte";
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";
  import type { PendingShot } from "./pending-shots.ts";
  import { formatVideoDuration } from "./video-recorder.ts";

  interface Props {
    shots: readonly PendingShot[];
    activeId: string | null;
    canCapture: boolean;
    onSelect: (id: string) => void;
    onRemove: (id: string) => void;
    onAdd: () => void;
  }

  const { shots, activeId, canCapture, onSelect, onRemove, onAdd }: Props = $props();
  const copyStore = getCopyStore();
  const stripLabel = $derived(copyText(copyStore, "dev.shot.strip_label").text);

  interface CachedThumb {
    readonly bytes: Uint8Array;
    readonly url: string;
  }

  let thumbCache: Record<string, CachedThumb> = {};
  let thumbUrls = $state<Record<string, string>>({});

  $effect(() => {
    const nextCache: Record<string, CachedThumb> = {};
    const nextUrls: Record<string, string> = {};
    for (const shot of shots) {
      if (isVideoAssetExt(shot.image.ext)) continue;
      const existing = thumbCache[shot.id];
      if (existing?.bytes === shot.image.bytes) {
        nextCache[shot.id] = existing;
        nextUrls[shot.id] = existing.url;
        continue;
      }
      const mime = assetMimeType(shot.image.ext);
      const url = URL.createObjectURL(new Blob([new Uint8Array(shot.image.bytes)], { type: mime }));
      nextCache[shot.id] = { bytes: shot.image.bytes, url };
      nextUrls[shot.id] = url;
    }
    for (const [id, entry] of Object.entries(thumbCache)) {
      if (nextCache[id]?.url !== entry.url) URL.revokeObjectURL(entry.url);
    }
    thumbCache = nextCache;
    thumbUrls = nextUrls;
  });

  onDestroy(() => {
    for (const entry of Object.values(thumbCache)) URL.revokeObjectURL(entry.url);
    thumbCache = {};
  });
</script>

<div class="flex flex-col gap-1" data-shot-strip="true">
  <div class="flex items-center justify-between gap-2 text-3xs">
    <span class="font-semibold text-foreground tabular-nums">
      {shots.length}
      {shots.length === 1 ? "shot" : "shots"}
    </span>
    <span class="text-muted-foreground"><Copy id="dev.shot.paste_more" /></span>
  </div>
  <div class="flex items-center gap-1.5 overflow-x-auto px-px py-0.5" role="listbox" aria-label={stripLabel}>
    {#each shots as shot, idx (shot.id)}
      {@const isActive = shot.id === activeId}
      {@const isVideo = isVideoAssetExt(shot.image.ext)}
      <div
        class="relative h-9.5 w-14 shrink-0 overflow-hidden rounded-control border-[1.5px] bg-muted {isActive
          ? 'border-primary ring-1 ring-primary/35'
          : 'border-border'}"
        data-shot-thumb={shot.id}
      >
        <button
          type="button"
          role="option"
          aria-selected={isActive}
          aria-label="Select shot {idx + 1}"
          class="flex size-full cursor-pointer items-center justify-center bg-transparent p-0 text-foreground"
          onclick={() => onSelect(shot.id)}
        >
          {#if isVideo}
            <span class="flex flex-col items-center justify-center gap-px text-destructive">
              <Icon name="video" size={14} />
              {#if shot.image.durationMs !== undefined}
                <span class="text-3xs text-muted-foreground tabular-nums">
                  {formatVideoDuration(shot.image.durationMs)}
                </span>
              {/if}
            </span>
          {:else if thumbUrls[shot.id]}
            <img src={thumbUrls[shot.id]} alt="Shot {idx + 1}" class="block size-full object-cover" draggable="false" />
          {/if}
          <span
            class="pointer-events-none absolute bottom-0.5 left-1 inline-flex h-3.5 items-center gap-0.5 rounded-sm bg-popover/85 px-1 text-3xs font-semibold text-popover-foreground tabular-nums"
          >
            {idx + 1}
            {#if shot.boxes.length > 0}
              <span class="size-1.5 rounded-full bg-warning" aria-hidden="true"></span>
            {/if}
          </span>
        </button>
        <Tooltip label="Remove shot {idx + 1}" side="top" class="absolute top-0.5 right-0.5">
          <button
            type="button"
            class="inline-flex size-4 cursor-pointer items-center justify-center rounded-full bg-popover/85 p-0 text-muted-foreground hover:bg-destructive hover:text-destructive-foreground"
            aria-label="Remove shot {idx + 1}"
            onclick={(e) => {
              e.stopPropagation();
              onRemove(shot.id);
            }}
          >
            <Icon name="x" size={10} strokeWidth={2.4} />
          </button>
        </Tooltip>
      </div>
    {/each}
    <Tooltip
      label={canCapture ? "Capture another screenshot (or paste)" : "Attach another image (or paste)"}
      shortcut="⌘V"
      side="top"
    >
      <button
        type="button"
        class="inline-flex h-9.5 w-12.5 shrink-0 cursor-pointer flex-col items-center justify-center gap-px rounded-control border border-dashed border-border bg-muted/60 p-0 text-3xs font-medium text-muted-foreground hover:border-ring hover:bg-accent hover:text-accent-foreground"
        data-shot-add="true"
        onclick={onAdd}
      >
        <Icon name="plus" size={13} />
        <Copy id="dev.shot.add" />
      </button>
    </Tooltip>
  </div>
</div>
