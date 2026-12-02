<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button } from "@context/ui";
  import FolderOpen from "@lucide/svelte/icons/folder-open";
  import Pause from "@lucide/svelte/icons/pause";
  import Play from "@lucide/svelte/icons/play";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import X from "@lucide/svelte/icons/x";
  import type { BrowserDownloadSummary } from "$shared/browser-ipc";
  import {
    clampPopoverPosition,
    OVERLAY_META,
    type BrowserOverlayAction,
    type OverlayRect,
  } from "$shared/browser-overlay";
  import { copyPlain } from "../../copy";

  const {
    anchor,
    downloads,
    onAction,
  }: {
    anchor: OverlayRect;
    downloads: readonly BrowserDownloadSummary[];
    onAction: (action: BrowserOverlayAction) => void;
  } = $props();

  const pos = $derived(
    clampPopoverPosition(anchor, OVERLAY_META.downloads.width, {
      width: window.innerWidth,
      height: window.innerHeight,
    }),
  );

  const hasClearable = $derived(downloads.some((dl) => dl.status !== "progressing" && dl.status !== "paused"));

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function downloadPct(dl: BrowserDownloadSummary): number {
    if (dl.totalBytes <= 0) return dl.status === "completed" ? 100 : 40;
    return Math.min(100, Math.round((dl.receivedBytes / dl.totalBytes) * 100));
  }
</script>

<div
  class="fixed inset-0 z-50"
  role="presentation"
  data-modal-dialog="true"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) onAction({ type: "dismiss" });
  }}
>
  <div
    role="dialog"
    aria-label={copyPlain("browser.downloads.title")}
    tabindex={-1}
    class="fixed flex w-90 flex-col gap-2.5 rounded-popover border border-border bg-popover p-3 text-popover-foreground shadow-xl outline-none"
    style={`left: ${pos.left}px; top: ${pos.top}px;`}
  >
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-medium text-foreground">
        <Copy id="browser.downloads.title" />
      </span>
      <div class="flex items-center gap-1">
        {#if hasClearable}
          <Button
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            onclick={() => onAction({ type: "clear-downloads" })}
          >
            <Trash2 />
            <Copy id="browser.downloads.clear_finished" />
          </Button>
        {/if}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={copyPlain("browser.downloads.close")}
          class="text-muted-foreground"
          onclick={() => onAction({ type: "dismiss" })}
        >
          <X class="size-3.5" />
        </Button>
      </div>
    </div>

    {#if downloads.length === 0}
      <p class="py-5 text-center text-xs text-muted-foreground">
        <Copy id="browser.downloads.empty" />
      </p>
    {:else}
      <div class="flex max-h-64 flex-col gap-1.5 overflow-y-auto">
        {#each downloads as dl (dl.id)}
          <div class="flex items-center gap-2 rounded-control border border-border bg-background px-2.5 py-2 text-xs">
            <div class="min-w-0 flex-1">
              <div class="truncate font-medium text-foreground">{dl.filename}</div>
              <div class="mt-1 flex items-center gap-2">
                {#if dl.status === "progressing" || dl.status === "paused"}
                  <div class="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                    <div class="h-full bg-primary transition-all" style={`width: ${downloadPct(dl)}%`}></div>
                  </div>
                {/if}
                <span class="shrink-0 text-2xs text-muted-foreground tabular-nums">
                  {#if dl.status === "progressing"}
                    {downloadPct(dl)}%, {formatBytes(dl.receivedBytes)}
                  {:else}
                    <Copy id="browser.downloads.status" variant={dl.status} />, {formatBytes(dl.receivedBytes)}
                  {/if}
                </span>
              </div>
            </div>
            {#if dl.status === "progressing"}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={copyPlain("browser.downloads.pause")}
                class="text-muted-foreground"
                onclick={() => onAction({ type: "download-action", id: dl.id, action: "pause" })}
              >
                <Pause />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={copyPlain("browser.downloads.cancel")}
                class="text-muted-foreground"
                onclick={() => onAction({ type: "download-action", id: dl.id, action: "cancel" })}
              >
                <X />
              </Button>
            {:else if dl.status === "paused"}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={copyPlain("browser.downloads.resume")}
                class="text-muted-foreground"
                onclick={() => onAction({ type: "download-action", id: dl.id, action: "resume" })}
              >
                <Play />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={copyPlain("browser.downloads.cancel")}
                class="text-muted-foreground"
                onclick={() => onAction({ type: "download-action", id: dl.id, action: "cancel" })}
              >
                <X />
              </Button>
            {:else if dl.status === "completed"}
              <Button
                variant="outline"
                size="sm"
                onclick={() => onAction({ type: "download-action", id: dl.id, action: "open" })}
              >
                <Copy id="browser.downloads.open" />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={copyPlain("browser.downloads.reveal")}
                class="text-muted-foreground"
                onclick={() => onAction({ type: "download-action", id: dl.id, action: "reveal" })}
              >
                <FolderOpen />
              </Button>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>
