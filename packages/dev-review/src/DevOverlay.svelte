<script lang="ts">
  import { onMount } from "svelte";
  import { type CopyReviewAdapter, getCopyStore } from "./copy-store.svelte";
  import DevFeedbackDrawer from "./DevFeedbackDrawer.svelte";
  import DevInspectorPopover from "./DevInspectorPopover.svelte";
  import { devFeedback } from "./feedback.svelte";
  import { pickInspectTarget } from "./inspect";

  interface Props {
    copy?: CopyReviewAdapter | undefined;
    feedbackEndpoint?: string | undefined;
    feedbackFileLabel?: string | undefined;
  }

  const { copy, feedbackEndpoint = "/__dev/feedback", feedbackFileLabel = ".local/ui-feedback.json" }: Props = $props();

  const contextCopy = getCopyStore();
  const activeCopy = $derived(copy ?? contextCopy);

  let copiedPrompt = $state(false);

  function toggleInspect(): void {
    const next = devFeedback.toggleInspect();
    if (activeCopy) activeCopy.reviewMode = next;
  }

  function stopInspect(): void {
    devFeedback.stopInspect();
    if (activeCopy) activeCopy.reviewMode = false;
  }

  function handleOverlayMove(e: PointerEvent): void {
    if (devFeedback.selected) return;
    devFeedback.hovered = pickInspectTarget(e.clientX, e.clientY);
  }

  function handleOverlayClick(e: MouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    const picked = pickInspectTarget(e.clientX, e.clientY);
    devFeedback.selectTarget(picked);
    devFeedback.hovered = picked;
  }

  async function copyAgentPrompt(): Promise<void> {
    await navigator.clipboard.writeText(devFeedback.formatPromptForAgent());
    copiedPrompt = true;
    setTimeout(() => {
      copiedPrompt = false;
    }, 1500);
  }

  function handleWindowKeyDown(e: KeyboardEvent): void {
    if (e.key === "Escape" && devFeedback.inspecting) {
      if (devFeedback.selected) devFeedback.selectTarget(null);
      else stopInspect();
    } else if (e.altKey && e.shiftKey && e.key.toLowerCase() === "i") {
      e.preventDefault();
      toggleInspect();
    }
  }

  onMount(() => {
    devFeedback.configure(feedbackEndpoint, feedbackFileLabel);
    void devFeedback.load();
    window.addEventListener("keydown", handleWindowKeyDown);
    return () => window.removeEventListener("keydown", handleWindowKeyDown);
  });
</script>

{#if devFeedback.inspecting}
  <div
    data-dev-overlay="true"
    role="presentation"
    class="dr-shield"
    onpointermove={handleOverlayMove}
    onclick={handleOverlayClick}
  ></div>
{/if}

{#if devFeedback.inspecting && (devFeedback.selected ?? devFeedback.hovered)}
  {@const active = devFeedback.selected ?? devFeedback.hovered}
  {#if active}
    <div
      data-dev-overlay="true"
      class="dr-highlight"
      style="left: {active.rect.x - 2}px; top: {active.rect.y - 2}px; width: {active.rect.width + 4}px; height: {active
        .rect.height + 4}px;"
    >
      <div class="dr-badge">
        {active.copyId ? `copy:${active.copyId}` : active.tag}
        {#if active.svelteLoc}
          <span class="dr-badge-loc">{active.svelteLoc}</span>
        {/if}
      </div>
    </div>
  {/if}
{/if}

{#if devFeedback.selected}
  <DevInspectorPopover target={devFeedback.selected} copy={activeCopy} />
{/if}

{#if devFeedback.drawerOpen}
  <DevFeedbackDrawer />
{/if}

<div data-dev-overlay="true" class="dr-pill">
  <button
    type="button"
    aria-pressed={devFeedback.inspecting}
    title="Toggle dev inspect (Alt+Shift+I)"
    class="dr-pill-btn {devFeedback.inspecting ? 'dr-pill-active' : ''}"
    onclick={toggleInspect}
  >
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
      <circle cx="8" cy="8" r="5" />
      <path d="M8 1v2.5M8 12.5V15M1 8h2.5M12.5 8H15" stroke-linecap="round" />
    </svg>
    <span>{devFeedback.inspecting ? "Inspecting" : "Inspect"}</span>
    {#if activeCopy && activeCopy.draftCount > 0}
      <span class="dr-count">{activeCopy.draftCount}</span>
    {/if}
  </button>

  <button
    type="button"
    title="Open agent feedback queue ({feedbackFileLabel})"
    class="dr-pill-btn"
    onclick={() => {
      devFeedback.drawerOpen = !devFeedback.drawerOpen;
    }}
  >
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
      <path d="M2.5 3.5h11v7.5H6l-3.5 2.5V3.5z" stroke-linejoin="round" />
    </svg>
    <span class="dr-num">{devFeedback.openPins.length}</span>
  </button>

  {#if devFeedback.openPins.length > 0}
    <button
      type="button"
      title="Copy structured feedback prompt for agent"
      class="dr-pill-btn dr-pill-copy"
      onclick={() => void copyAgentPrompt()}
    >
      <span>{copiedPrompt ? "Copied" : "Copy prompt"}</span>
    </button>
  {/if}
</div>

<style>
  .dr-shield {
    position: fixed;
    inset: 0;
    z-index: 9990;
    cursor: crosshair;
  }
  .dr-highlight {
    pointer-events: none;
    position: fixed;
    z-index: 9992;
    border-radius: 5px;
    border: 2px solid #fbbf24;
    background: rgba(251, 191, 36, 0.1);
    box-sizing: border-box;
  }
  .dr-badge {
    position: absolute;
    top: -24px;
    left: 0;
    white-space: nowrap;
    border-radius: 4px;
    background: #09090b;
    padding: 2px 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10px;
    color: #fcd34d;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  }
  .dr-badge-loc {
    margin-left: 6px;
    color: #a1a1aa;
  }
  .dr-pill {
    position: fixed;
    bottom: 16px;
    right: 16px;
    z-index: 9993;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px;
    border-radius: 9999px;
    border: 1px solid #3f3f46;
    background: rgba(10, 10, 10, 0.94);
    color: #e4e4e7;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
    backdrop-filter: blur(12px);
    font-family:
      ui-sans-serif,
      system-ui,
      -apple-system,
      sans-serif;
  }
  .dr-pill-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px;
    border-radius: 9999px;
    border: none;
    background: transparent;
    color: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }
  .dr-pill-btn:hover {
    background: #27272a;
  }
  .dr-pill-active {
    background: #fbbf24;
    color: #09090b;
  }
  .dr-pill-active:hover {
    background: #f59e0b;
  }
  .dr-pill-copy {
    background: #27272a;
    color: #f4f4f5;
  }
  .dr-pill-copy:hover {
    background: #3f3f46;
  }
  .dr-count {
    border-radius: 9999px;
    background: rgba(9, 9, 11, 0.8);
    padding: 2px 6px;
    font-size: 10px;
    line-height: 1;
    color: #fcd34d;
    font-variant-numeric: tabular-nums;
  }
  .dr-num {
    font-variant-numeric: tabular-nums;
  }
</style>
