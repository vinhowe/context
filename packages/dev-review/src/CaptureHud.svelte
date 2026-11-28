<script lang="ts">
  import { devFeedback } from "./feedback.svelte";
  import { quickDraft } from "./quick-draft.svelte.ts";

  interface Props {
    dragging: boolean;
    onCancel: () => void;
  }

  const { dragging, onCancel }: Props = $props();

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
    class="dr-cap-hud"
    role="toolbar"
    tabindex={-1}
    aria-label="Issue capture mode"
    onpointerdown={(e) => e.stopPropagation()}
  >
    {#if devFeedback.canCaptureVideo}
      <div class="dr-seg" role="radiogroup" aria-label="Capture type">
        <button
          type="button"
          role="radio"
          aria-checked={devFeedback.captureMode === "screenshot"}
          class="dr-seg-btn {devFeedback.captureMode === 'screenshot' ? 'dr-seg-on' : ''}"
          onclick={() => devFeedback.setCaptureMode("screenshot")}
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
            <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
            <circle cx="12" cy="13" r="3" />
          </svg>
          <span>Screenshot</span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={devFeedback.captureMode === "video"}
          class="dr-seg-btn {devFeedback.captureMode === 'video' ? 'dr-seg-video' : ''}"
          onclick={() => devFeedback.setCaptureMode("video")}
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
            <path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" />
            <rect x="2" y="6" width="14" height="12" rx="2" />
          </svg>
          <span>Video</span>
        </button>
      </div>
    {/if}
    <span class="dr-cap-hint">{captureHint}</span>
    {#if devFeedback.canCaptureVideo}
      <kbd class="dr-kbd" title="Press V to toggle Screenshot / Video">V</kbd>
    {/if}
    <button type="button" class="dr-cap-cancel" onclick={onCancel}>Cancel</button>
  </div>
{/if}

{#if devFeedback.captureError}
  <div data-dev-overlay="true" role="alert" class="dr-cap-err" onpointerdown={(e) => e.stopPropagation()}>
    <span>{devFeedback.captureError}</span>
    <button
      type="button"
      class="dr-cap-err-close"
      aria-label="Dismiss capture error"
      onclick={() => devFeedback.clearCaptureError()}
    >
      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8">
        <path d="M4 4l8 8M12 4l-8 8" stroke-linecap="round" />
      </svg>
    </button>
  </div>
{/if}

<style>
  .dr-cap-hud {
    position: fixed;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 9994;
    display: flex;
    align-items: center;
    gap: 8px;
    border-radius: 9999px;
    border: 1px solid #3f3f46;
    background: rgba(9, 9, 11, 0.94);
    color: #f4f4f5;
    padding: 4px 10px 4px 4px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
    backdrop-filter: blur(12px);
    font-family:
      ui-sans-serif,
      system-ui,
      -apple-system,
      sans-serif;
    font-size: 12px;
    white-space: nowrap;
  }
  .dr-seg {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: 9999px;
    background: #18181b;
    border: 1px solid #27272a;
  }
  .dr-seg-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 9px;
    border-radius: 9999px;
    border: none;
    background: transparent;
    color: #a1a1aa;
    font-family: inherit;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }
  .dr-seg-btn:hover {
    color: #f4f4f5;
  }
  .dr-seg-on {
    background: #f4f4f5;
    color: #09090b;
    font-weight: 600;
  }
  .dr-seg-video {
    background: #ef4444;
    color: #ffffff;
    font-weight: 600;
  }
  .dr-cap-hint {
    color: #d4d4d8;
    font-size: 12px;
  }
  .dr-kbd {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    height: 18px;
    padding: 0 4px;
    border-radius: 4px;
    border: 1px solid #3f3f46;
    background: #18181b;
    color: #a1a1aa;
    font-family: inherit;
    font-size: 10px;
    font-weight: 600;
  }
  .dr-cap-cancel {
    height: 24px;
    padding: 0 8px;
    border-radius: 9999px;
    border: 1px solid #3f3f46;
    background: transparent;
    color: #d4d4d8;
    font-family: inherit;
    font-size: 11px;
    cursor: pointer;
  }
  .dr-cap-cancel:hover {
    background: #27272a;
    color: #ffffff;
  }
  .dr-cap-err {
    position: fixed;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 9996;
    display: flex;
    align-items: center;
    gap: 8px;
    border-radius: 9999px;
    border: 1px solid rgba(239, 68, 68, 0.55);
    background: rgba(24, 10, 12, 0.96);
    color: #fecaca;
    padding: 6px 10px 6px 14px;
    font-family:
      ui-sans-serif,
      system-ui,
      -apple-system,
      sans-serif;
    font-size: 12px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
  }
  .dr-cap-err-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border: none;
    border-radius: 9999px;
    background: transparent;
    color: #fca5a5;
    cursor: pointer;
  }
  .dr-cap-err-close:hover {
    background: rgba(239, 68, 68, 0.2);
    color: #ffffff;
  }
</style>
