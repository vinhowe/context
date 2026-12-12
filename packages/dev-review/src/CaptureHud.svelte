<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  import Copy from "./Copy.svelte";
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";
  import { devFeedback, quickDraft } from "./feedback.svelte";
  import { formatVideoDuration, MAX_VIDEO_DURATION_MS } from "./video-recorder.ts";

  interface Props {
    dragging: boolean;
    onCancel: () => void;
  }

  const { dragging, onCancel }: Props = $props();
  const copyStore = getCopyStore();
  const modeLabel = $derived(copyText(copyStore, "dev.capture.mode_label").text);
  const typeLabel = $derived(copyText(copyStore, "dev.capture.type_label").text);
  const dismissErrorLabel = $derived(copyText(copyStore, "dev.capture.dismiss_error").text);
  const recordingLabel = $derived(copyText(copyStore, "dev.capture.recording_label").text);

  const captureHint = $derived.by(() => {
    const isVideo = devFeedback.captureMode === "video";
    if (quickDraft.isReplacing) return isVideo ? "Drag area to re-record" : "Drag to replace shot";
    if (quickDraft.count > 0) {
      const nextNum = quickDraft.count + 1;
      return isVideo ? `Drag area to add video #${String(nextNum)}` : `Drag to add shot #${String(nextNum)}`;
    }
    return isVideo ? "Drag area to record" : "Drag to highlight";
  });

  const rect = $derived(devFeedback.recordingRect);
  const elapsedLabel = $derived(formatVideoDuration(devFeedback.recordingElapsedMs));
  const maxLabel = formatVideoDuration(MAX_VIDEO_DURATION_MS);

  const hudPos = $derived.by(() => {
    if (!rect || typeof window === "undefined") return { left: 16, top: 12 };
    const hudW = 248;
    const hudH = 36;
    const margin = 10;
    const maxLeft = Math.max(margin, window.innerWidth - hudW - margin);
    const left = Math.max(margin, Math.min(maxLeft, Math.round(rect.x + rect.width / 2 - hudW / 2)));
    if (rect.y >= hudH + margin * 2) return { left, top: Math.round(rect.y - hudH - margin) };
    if (rect.y + rect.height + hudH + margin * 2 <= window.innerHeight) {
      return { left, top: Math.round(rect.y + rect.height + margin) };
    }
    return { left, top: 12 };
  });
</script>

{#if devFeedback.regionCapturing && !dragging}
  <div
    data-dev-overlay="true"
    class="fixed top-3 left-1/2 z-94 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border border-border bg-popover/95 py-1 pr-2.5 pl-1 font-sans text-xs text-popover-foreground shadow-xl backdrop-blur-md"
    role="toolbar"
    tabindex={-1}
    aria-label={modeLabel}
    onpointerdown={(e) => e.stopPropagation()}
  >
    {#if devFeedback.canCaptureVideo}
      <div
        class="inline-flex items-center gap-0.5 rounded-full border border-border bg-muted p-0.5"
        role="radiogroup"
        aria-label={typeLabel}
      >
        <button
          type="button"
          role="radio"
          aria-checked={devFeedback.captureMode === "screenshot"}
          class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full px-2.5 text-2xs {devFeedback.captureMode ===
          'screenshot'
            ? 'bg-primary font-semibold text-primary-foreground'
            : 'bg-transparent font-medium text-muted-foreground hover:text-foreground'}"
          onclick={() => devFeedback.setCaptureMode("screenshot")}
        >
          <Icon name="camera" size={13} />
          <Copy id="dev.capture.screenshot" />
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={devFeedback.captureMode === "video"}
          class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full px-2.5 text-2xs {devFeedback.captureMode ===
          'video'
            ? 'bg-destructive font-semibold text-destructive-foreground'
            : 'bg-transparent font-medium text-muted-foreground hover:text-foreground'}"
          onclick={() => devFeedback.setCaptureMode("video")}
        >
          <Icon name="video" size={13} />
          <Copy id="dev.capture.video" />
        </button>
      </div>
    {/if}
    <span class="text-xs text-muted-foreground">{captureHint}</span>
    {#if devFeedback.canCaptureVideo}
      <Tooltip label="Toggle Screenshot / Video" shortcut="V" side="bottom">
        <kbd
          class="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-sm border border-border bg-muted px-1 font-sans text-3xs font-semibold text-muted-foreground"
        >
          V
        </kbd>
      </Tooltip>
    {/if}
    <button
      type="button"
      class="h-6 cursor-pointer rounded-full border border-border bg-transparent px-2 text-2xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
      onclick={onCancel}
    >
      <Copy id="dev.capture.cancel" />
    </button>
  </div>
{/if}

{#if devFeedback.captureError}
  <div
    data-dev-overlay="true"
    role="alert"
    class="fixed top-3 left-1/2 z-96 flex -translate-x-1/2 items-center gap-2 rounded-full border border-destructive/50 bg-popover/95 py-1.5 pr-2.5 pl-3.5 font-sans text-xs text-destructive shadow-xl backdrop-blur-md"
    onpointerdown={(e) => e.stopPropagation()}
  >
    <span>{devFeedback.captureError}</span>
    <button
      type="button"
      class="inline-flex size-5 cursor-pointer items-center justify-center rounded-full bg-transparent text-destructive hover:bg-destructive/15"
      aria-label={dismissErrorLabel}
      onclick={() => devFeedback.clearCaptureError()}
    >
      <Icon name="x" size={12} strokeWidth={1.8} />
    </button>
  </div>
{/if}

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
        <Icon name="square" size={10} />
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
