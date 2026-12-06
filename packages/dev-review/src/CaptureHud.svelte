<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  import Copy from "./Copy.svelte";
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";
  import { devFeedback } from "./feedback.svelte";
  import { quickDraft } from "./quick-draft.svelte.ts";

  interface Props {
    dragging: boolean;
    onCancel: () => void;
  }

  const { dragging, onCancel }: Props = $props();
  const copyStore = getCopyStore();
  const modeLabel = $derived(copyText(copyStore, "dev.capture.mode_label").text);
  const typeLabel = $derived(copyText(copyStore, "dev.capture.type_label").text);
  const dismissErrorLabel = $derived(copyText(copyStore, "dev.capture.dismiss_error").text);

  const captureHint = $derived.by(() => {
    const isVideo = devFeedback.captureMode === "video";
    if (quickDraft.isReplacing) return isVideo ? "Drag area to re-record" : "Drag to replace shot";
    if (quickDraft.count > 0) {
      const nextNum = quickDraft.count + 1;
      return isVideo ? `Drag area to add video #${String(nextNum)}` : `Drag to add shot #${String(nextNum)}`;
    }
    return isVideo ? "Drag area to record" : "Drag to highlight";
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
