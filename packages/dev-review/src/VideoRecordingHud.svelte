<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  import Copy from "./Copy.svelte";
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";
  import { devFeedback } from "./feedback.svelte";
  import { formatVideoDuration, MAX_VIDEO_DURATION_MS } from "./video-recorder.ts";

  const copyStore = getCopyStore();
  const recordingLabel = $derived(copyText(copyStore, "dev.capture.recording_label").text);
  const rect = $derived(devFeedback.recordingRect);
  const elapsedLabel = $derived(formatVideoDuration(devFeedback.recordingElapsedMs));
  const maxLabel = formatVideoDuration(MAX_VIDEO_DURATION_MS);

  const hudPos = $derived.by(() => {
    if (!rect || typeof window === "undefined") return { left: 16, top: 12 };
    const hudW = 248;
    const hudH = 36;
    const margin = 10;
    const maxLeft = Math.max(margin, window.innerWidth - hudW - margin);
    const centered = rect.x + rect.width / 2 - hudW / 2;
    const left = Math.max(margin, Math.min(maxLeft, Math.round(centered)));
    if (rect.y >= hudH + margin * 2) return { left, top: Math.round(rect.y - hudH - margin) };
    if (rect.y + rect.height + hudH + margin * 2 <= window.innerHeight) {
      return { left, top: Math.round(rect.y + rect.height + margin) };
    }
    return { left, top: 12 };
  });
</script>

{#if rect}
  <div
    data-dev-overlay="true"
    data-dev-nonblocking="true"
    aria-hidden="true"
    class="pointer-events-none fixed z-92 rounded-control border-2 border-destructive ring-1 ring-black/50"
    style="left: {rect.x - 3}px; top: {rect.y - 3}px; width: {rect.width + 6}px; height: {rect.height + 6}px;"
  ></div>

  <div
    data-dev-overlay="true"
    data-dev-nonblocking="true"
    role="status"
    aria-label={recordingLabel}
    class="fixed z-95 flex h-9 items-center gap-2 whitespace-nowrap rounded-full border border-border bg-popover/95 pr-1.5 pl-2.5 font-sans text-xs text-popover-foreground shadow-xl backdrop-blur-md"
    style="left: {hudPos.left}px; top: {hudPos.top}px;"
  >
    <span class="size-2 animate-pulse rounded-full bg-destructive motion-reduce:animate-none" aria-hidden="true"></span>
    <span class="min-w-17 text-xs font-medium text-popover-foreground tabular-nums">
      {elapsedLabel} / {maxLabel}
    </span>
    <Tooltip label="Stop and attach video" shortcut="↵" side="bottom">
      <button
        type="button"
        class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full bg-destructive px-2.5 text-2xs font-semibold text-destructive-foreground hover:bg-destructive/90"
        onclick={() => void devFeedback.stopAreaVideo()}
      >
        <Icon name="square" size={10} strokeWidth={2.4} />
        <Copy id="dev.capture.stop" />
      </button>
    </Tooltip>
    <Tooltip label="Discard recording" shortcut="Esc" side="bottom">
      <button
        type="button"
        class="h-6 cursor-pointer rounded-full border border-border bg-transparent px-2 text-2xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        onclick={() => devFeedback.cancelCapture()}
      >
        <Copy id="dev.capture.cancel" />
      </button>
    </Tooltip>
  </div>
{/if}
