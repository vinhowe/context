<script lang="ts">
  import { assetMimeType, isVideoAssetExt } from "@context/issues/core";
  import { onDestroy } from "svelte";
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

<div class="dr-strip-wrap" data-shot-strip="true">
  <div class="dr-strip-meta">
    <span class="dr-strip-count">{shots.length} {shots.length === 1 ? "shot" : "shots"}</span>
    <span class="dr-strip-hint">Paste or add more</span>
  </div>
  <div class="dr-strip" role="listbox" aria-label="Attached screenshots and clips">
    {#each shots as shot, idx (shot.id)}
      {@const isActive = shot.id === activeId}
      {@const isVideo = isVideoAssetExt(shot.image.ext)}
      <div class="dr-thumb-slot {isActive ? 'dr-thumb-active' : ''}" data-shot-thumb={shot.id}>
        <button
          type="button"
          role="option"
          aria-selected={isActive}
          aria-label="Select shot {idx + 1}"
          class="dr-thumb-btn"
          onclick={() => onSelect(shot.id)}
        >
          {#if isVideo}
            <span class="dr-thumb-video">
              <svg
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" />
                <rect x="2" y="6" width="14" height="12" rx="2" />
              </svg>
              {#if shot.image.durationMs !== undefined}
                <span class="dr-thumb-dur">{formatVideoDuration(shot.image.durationMs)}</span>
              {/if}
            </span>
          {:else if thumbUrls[shot.id]}
            <img src={thumbUrls[shot.id]} alt="Shot {idx + 1}" class="dr-thumb-img" draggable="false" />
          {/if}
          <span class="dr-thumb-idx">
            {idx + 1}
            {#if shot.boxes.length > 0}
              <span class="dr-thumb-dot" title="{shot.boxes.length} highlight boxes"></span>
            {/if}
          </span>
        </button>
        <button
          type="button"
          class="dr-thumb-rm"
          aria-label="Remove shot {idx + 1}"
          title="Remove shot {idx + 1}"
          onclick={(e) => {
            e.stopPropagation();
            onRemove(shot.id);
          }}
        >
          <svg
            viewBox="0 0 24 24"
            width="10"
            height="10"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        </button>
      </div>
    {/each}
    <button
      type="button"
      class="dr-thumb-add"
      data-shot-add="true"
      title={canCapture ? "Capture another screenshot (or paste with ⌘V)" : "Attach another image (or paste with ⌘V)"}
      onclick={onAdd}
    >
      <svg
        viewBox="0 0 24 24"
        width="13"
        height="13"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M5 12h14" />
        <path d="M12 5v14" />
      </svg>
      <span>Add</span>
    </button>
  </div>
</div>

<style>
  .dr-strip-wrap {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .dr-strip-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 10px;
  }
  .dr-strip-count {
    font-weight: 600;
    color: #e4e4e7;
    font-variant-numeric: tabular-nums;
  }
  .dr-strip-hint {
    color: #a1a1aa;
  }
  .dr-strip {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow-x: auto;
    padding: 2px 1px;
  }
  .dr-thumb-slot {
    position: relative;
    flex-shrink: 0;
    width: 56px;
    height: 38px;
    border-radius: 6px;
    border: 1.5px solid #3f3f46;
    background: #18181b;
    overflow: hidden;
    box-sizing: border-box;
  }
  .dr-thumb-active {
    border-color: #f4f4f5;
    box-shadow: 0 0 0 1px rgba(244, 244, 245, 0.35);
  }
  .dr-thumb-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    padding: 0;
    border: none;
    background: transparent;
    color: #e4e4e7;
    cursor: pointer;
  }
  .dr-thumb-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .dr-thumb-video {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    color: #fca5a5;
  }
  .dr-thumb-dur {
    font-size: 9px;
    font-variant-numeric: tabular-nums;
    color: #d4d4d8;
  }
  .dr-thumb-idx {
    position: absolute;
    left: 3px;
    bottom: 2px;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 0 4px;
    height: 14px;
    border-radius: 3px;
    background: rgba(9, 9, 11, 0.82);
    color: #f4f4f5;
    font-size: 9px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  .dr-thumb-dot {
    width: 5px;
    height: 5px;
    border-radius: 9999px;
    background: #fbbf24;
  }
  .dr-thumb-rm {
    position: absolute;
    top: 2px;
    right: 2px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 15px;
    height: 15px;
    padding: 0;
    border: none;
    border-radius: 9999px;
    background: rgba(9, 9, 11, 0.85);
    color: #d4d4d8;
    cursor: pointer;
  }
  .dr-thumb-rm:hover {
    background: #dc2626;
    color: #ffffff;
  }
  .dr-thumb-add {
    flex-shrink: 0;
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    width: 50px;
    height: 38px;
    padding: 0;
    border-radius: 6px;
    border: 1px dashed #52525b;
    background: rgba(24, 24, 27, 0.7);
    color: #d4d4d8;
    font-family: inherit;
    font-size: 10px;
    font-weight: 500;
    cursor: pointer;
    box-sizing: border-box;
  }
  .dr-thumb-add:hover {
    border-color: #a1a1aa;
    background: #27272a;
    color: #ffffff;
  }
</style>
