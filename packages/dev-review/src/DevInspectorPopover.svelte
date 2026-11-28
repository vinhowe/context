<script lang="ts">
  import CopyProvenanceSection from "./CopyProvenanceSection.svelte";
  import type { CopyReviewAdapter } from "./copy-store.svelte";
  import DrIcon from "./DrIcon.svelte";
  import { devFeedback, type FeedbackIntent } from "./feedback.svelte";
  import { computePopoverPosition, paddedCaptureRect, type InspectedTarget } from "./inspect";
  import {
    appendPendingShot,
    appendPendingShots,
    createPendingShotsState,
    removePendingShot,
    type PendingShotsState,
  } from "./pending-shots.ts";
  import PopoverShotChips from "./PopoverShotChips.svelte";
  import { cycleContainerTab, readPastedImages } from "./transport.ts";

  const INTENTS: { id: FeedbackIntent; label: string }[] = [
    { id: "remove", label: "Remove" },
    { id: "change", label: "Change" },
    { id: "move", label: "Move" },
    { id: "style", label: "Style" },
    { id: "note", label: "Note" },
  ];

  interface Props {
    target: InspectedTarget;
    copy?: CopyReviewAdapter | undefined;
  }

  const { target, copy }: Props = $props();

  const copyEntry = $derived(copy && target.copyId ? copy.entry(target.copyId) : undefined);

  let intent = $state<FeedbackIntent>("change");
  let note = $state("");
  let later = $state(false);
  let shotsState = $state<PendingShotsState>(createPendingShotsState());
  let saving = $state(false);
  let popoverEl: HTMLDivElement | undefined = $state();
  let noteEl: HTMLTextAreaElement | undefined = $state();

  $effect(() => {
    const _key = target.selector;
    intent = "change";
    note = "";
    later = false;
    shotsState = createPendingShotsState();
    queueMicrotask(() => noteEl?.focus());
  });

  const popoverPos = $derived(computePopoverPosition(target.rect, Boolean(copyEntry)));

  async function onPaste(e: ClipboardEvent): Promise<void> {
    const pasted = await readPastedImages(e);
    if (pasted.length > 0) shotsState = appendPendingShots(shotsState, pasted);
  }

  async function captureElementShot(): Promise<void> {
    const shot = await devFeedback.captureScreenshot(paddedCaptureRect(target.rect));
    if (shot) shotsState = appendPendingShot(shotsState, shot);
  }

  async function submitFeedback(): Promise<void> {
    if (saving) return;
    saving = true;
    try {
      const images = shotsState.shots.map((s) => s.image);
      await devFeedback.addPin(target, intent, note, { later, ...(images.length > 0 ? { images } : {}) });
      devFeedback.selectTarget(null);
    } finally {
      saving = false;
    }
  }

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      devFeedback.selectTarget(null);
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submitFeedback();
    } else if (e.key === "Tab") {
      cycleContainerTab(e, popoverEl);
    }
  }
</script>

<div
  bind:this={popoverEl}
  data-dev-overlay="true"
  role="dialog"
  tabindex="-1"
  aria-label="Dev element review and feedback"
  class="dr-popover"
  style="left: {popoverPos.x}px; top: {popoverPos.y}px;"
  onkeydown={onKeydown}
>
  <div class="dr-head">
    <div class="dr-meta">
      <div class="dr-loc">{target.svelteLoc ?? target.selector}</div>
      {#if target.copyId}
        <div class="dr-copy-tag">copy:{target.copyId} ({copyEntry?.status ?? "draft"})</div>
      {/if}
    </div>
    <button
      type="button"
      aria-label="Close inspector"
      class="dr-icon-btn"
      onclick={() => devFeedback.selectTarget(null)}
    >
      <DrIcon name="x" size={14} strokeWidth={1.8} />
    </button>
  </div>

  {#if copy && copyEntry && target.copyId}
    <CopyProvenanceSection copyId={target.copyId} {copyEntry} {copy} onSaved={() => devFeedback.selectTarget(null)} />
  {/if}

  <div class="dr-divider"></div>
  <div class="dr-section">
    <div class="dr-label">Agent Feedback</div>
    <div class="dr-intents">
      {#each INTENTS as item (item.id)}
        <button
          type="button"
          class="dr-chip {intent === item.id ? 'dr-chip-active' : ''}"
          onclick={() => {
            intent = item.id;
          }}
        >
          {item.label}
        </button>
      {/each}
    </div>
    <textarea
      bind:this={noteEl}
      rows="2"
      placeholder="Describe change or bug (⌘Enter to add, paste images)"
      class="dr-textarea"
      bind:value={note}
      onpaste={(e) => void onPaste(e)}></textarea>
    <PopoverShotChips
      shots={shotsState.shots}
      onRemove={(id: string) => (shotsState = removePendingShot(shotsState, id))}
    />
    <div class="dr-actions">
      {#if devFeedback.canCapture}
        <button type="button" class="dr-chip dr-chip-flex" onclick={() => void captureElementShot()}>
          {#if shotsState.shots.length > 0}
            <DrIcon name="plus" size={12} strokeWidth={2.2} />
            <span>Add shot</span>
          {:else}
            <span>Shot</span>
          {/if}
        </button>
      {/if}
      <button
        type="button"
        aria-pressed={later}
        class="dr-chip {later ? 'dr-chip-active' : ''}"
        onclick={() => (later = !later)}
      >
        Later
      </button>
      <button type="button" disabled={saving} class="dr-btn dr-btn-primary" onclick={() => void submitFeedback()}>
        {later ? "Park later" : "Add issue"}
      </button>
    </div>
  </div>
</div>

<style>
  .dr-popover {
    position: fixed;
    z-index: 9995;
    width: min(360px, calc(100vw - 16px));
    padding: 12px;
    border-radius: 14px;
    border: 1px solid #3f3f46;
    background: rgba(10, 10, 10, 0.96);
    color: #f4f4f5;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(12px);
    font-family:
      ui-sans-serif,
      system-ui,
      -apple-system,
      sans-serif;
    display: flex;
    flex-direction: column;
    gap: 10px;
    box-sizing: border-box;
  }
  .dr-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }
  .dr-meta {
    min-width: 0;
  }
  .dr-loc {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    color: #e4e4e7;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dr-copy-tag {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10px;
    color: #fbbf24;
    margin-top: 2px;
  }
  .dr-icon-btn {
    width: 28px;
    height: 28px;
    border-radius: 6px;
    border: none;
    background: transparent;
    color: #a1a1aa;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }
  .dr-icon-btn:hover {
    background: #27272a;
    color: #fff;
  }
  .dr-divider {
    height: 1px;
    background: #27272a;
  }
  .dr-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .dr-label {
    font-size: 11px;
    font-weight: 500;
    color: #d4d4d8;
  }
  .dr-textarea {
    width: 100%;
    box-sizing: border-box;
    border-radius: 6px;
    border: 1px solid #3f3f46;
    background: #18181b;
    color: #f4f4f5;
    font-size: 12px;
    padding: 8px 10px;
    resize: vertical;
    font-family: inherit;
    outline: none;
  }
  .dr-intents {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .dr-chip {
    height: 28px;
    padding: 0 10px;
    border-radius: 6px;
    border: 1px solid #3f3f46;
    background: transparent;
    color: #d4d4d8;
    font-size: 12px;
    cursor: pointer;
  }
  .dr-chip-flex {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .dr-chip:hover {
    background: #27272a;
  }
  .dr-chip-active {
    background: #f4f4f5;
    color: #09090b;
    border-color: #f4f4f5;
    font-weight: 600;
  }
  .dr-actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }
  .dr-btn {
    height: 28px;
    padding: 0 10px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    border: 1px solid transparent;
  }
  .dr-btn-primary {
    background: #f4f4f5;
    color: #09090b;
  }
  .dr-btn-primary:hover {
    background: #e4e4e7;
  }
</style>
