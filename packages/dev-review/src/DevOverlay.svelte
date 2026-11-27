<script lang="ts">
  import { onMount } from "svelte";
  import { type CopyReviewAdapter, getCopyStore } from "./copy-store.svelte";
  import DevFeedbackDrawer from "./DevFeedbackDrawer.svelte";
  import DevInspectorPopover from "./DevInspectorPopover.svelte";
  import DevPill from "./DevPill.svelte";
  import { devFeedback, type PillAnchor, type PillOffset } from "./feedback.svelte";
  import { pickInspectTarget } from "./inspect";
  import { createHttpReviewTransport, type ReviewTransport } from "./transport.ts";

  interface Props {
    copy?: CopyReviewAdapter | undefined;
    app?: string | undefined;
    transport?: ReviewTransport | undefined;
    feedbackEndpoint?: string | undefined;
    feedbackFileLabel?: string | undefined;
    anchor?: PillAnchor | undefined;
    offset?: PillOffset | undefined;
    class?: string | undefined;
  }

  const {
    copy,
    app,
    transport,
    feedbackEndpoint = "/__dev/feedback",
    feedbackFileLabel,
    anchor = "bottom-right",
    offset,
    class: wrapperClass,
  }: Props = $props();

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
    } else if (e.altKey && e.shiftKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      void devFeedback.openQuickIssue(true);
    }
  }

  onMount(() => {
    const activeTransport = transport ?? createHttpReviewTransport(feedbackEndpoint);
    activeCopy?.setTransport?.(activeTransport, app);
    devFeedback.configure({
      endpoint: feedbackEndpoint,
      feedbackLabel: feedbackFileLabel,
      app,
      transport: activeTransport,
      onCopyOverrides: (overrides) => activeCopy?.applyOverrides?.(overrides),
    });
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

<DevPill
  {app}
  inspecting={devFeedback.inspecting}
  draftCount={activeCopy?.draftCount ?? 0}
  openPinCount={devFeedback.openPins.length}
  {copiedPrompt}
  feedbackFileLabel={devFeedback.feedbackLabel}
  {anchor}
  {offset}
  {wrapperClass}
  onToggleInspect={toggleInspect}
  onQuickIssue={() => void devFeedback.openQuickIssue(true)}
  onToggleDrawer={() => {
    devFeedback.drawerOpen = !devFeedback.drawerOpen;
  }}
  onCopyPrompt={() => void copyAgentPrompt()}
/>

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
</style>
