<script lang="ts">
  import { devFeedback } from "./feedback.svelte";
  import { formatVideoDuration, MAX_VIDEO_DURATION_MS } from "./video-recorder.ts";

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
    class="dr-rec-frame"
    style="left: {rect.x - 3}px; top: {rect.y - 3}px; width: {rect.width + 6}px; height: {rect.height + 6}px;"
  ></div>

  <div
    data-dev-overlay="true"
    data-dev-nonblocking="true"
    role="status"
    aria-label="Recording area video"
    class="dr-rec-hud"
    style="left: {hudPos.left}px; top: {hudPos.top}px;"
  >
    <span class="dr-rec-dot" aria-hidden="true"></span>
    <span class="dr-rec-time">{elapsedLabel} / {maxLabel}</span>
    <button
      type="button"
      class="dr-rec-stop"
      title="Stop and attach video (Enter)"
      onclick={() => void devFeedback.stopAreaVideo()}
    >
      <svg viewBox="0 0 16 16" width="10" height="10" fill="currentColor" aria-hidden="true">
        <rect x="3" y="3" width="10" height="10" rx="1.5" />
      </svg>
      <span>Stop</span>
    </button>
    <button
      type="button"
      class="dr-rec-cancel"
      title="Discard recording (Esc)"
      onclick={() => devFeedback.cancelCapture()}
    >
      Cancel
    </button>
  </div>
{/if}

<style>
  .dr-rec-frame {
    position: fixed;
    z-index: 92;
    pointer-events: none;
    border-radius: 6px;
    border: 2px solid #ef4444;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
    box-sizing: border-box;
  }
  .dr-rec-hud {
    position: fixed;
    z-index: 95;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 36px;
    padding: 0 6px 0 10px;
    border-radius: 9999px;
    border: 1px solid #3f3f46;
    background: rgba(9, 9, 11, 0.94);
    color: #f4f4f5;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(12px);
    font-family:
      ui-sans-serif,
      system-ui,
      -apple-system,
      sans-serif;
    font-size: 12px;
    white-space: nowrap;
  }
  .dr-rec-dot {
    width: 8px;
    height: 8px;
    border-radius: 9999px;
    background: #ef4444;
    animation: dr-pulse 1.2s ease-in-out infinite;
  }
  @keyframes dr-pulse {
    0%,
    100% {
      opacity: 1;
      transform: scale(1);
    }
    50% {
      opacity: 0.4;
      transform: scale(0.85);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .dr-rec-dot {
      animation: none;
    }
  }
  .dr-rec-time {
    font-size: 12px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    color: #f4f4f5;
    min-width: 68px;
  }
  .dr-rec-stop {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 10px;
    border-radius: 9999px;
    border: none;
    background: #ef4444;
    color: #ffffff;
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  .dr-rec-stop:hover {
    background: #dc2626;
  }
  .dr-rec-cancel {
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
  .dr-rec-cancel:hover {
    background: #27272a;
    color: #ffffff;
  }
</style>
