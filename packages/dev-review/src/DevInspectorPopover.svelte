<script lang="ts">
  import { Icon } from "@context/ui";
  import CopyProvenanceSection from "./CopyProvenanceSection.svelte";
  import type { CopyReviewAdapter } from "./copy-store.svelte";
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
  class="fixed z-95 flex w-[min(360px,calc(100vw-16px))] flex-col gap-2.5 rounded-popover border border-border bg-popover/95 p-3 font-sans text-popover-foreground shadow-xl backdrop-blur-md"
  style="left: {popoverPos.x}px; top: {popoverPos.y}px;"
  onkeydown={onKeydown}
>
  <div class="flex items-start justify-between gap-2">
    <div class="min-w-0">
      <div class="truncate font-mono text-2xs text-foreground">{target.svelteLoc ?? target.selector}</div>
      {#if target.copyId}
        <div class="mt-0.5 font-mono text-3xs text-warning">copy:{target.copyId} ({copyEntry?.status ?? "draft"})</div>
      {/if}
    </div>
    <button
      type="button"
      aria-label="Close inspector"
      class="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-control text-muted-foreground hover:bg-accent hover:text-accent-foreground"
      onclick={() => devFeedback.selectTarget(null)}
    >
      <Icon name="x" size={14} strokeWidth={1.8} />
    </button>
  </div>

  {#if copy && copyEntry && target.copyId}
    <CopyProvenanceSection copyId={target.copyId} {copyEntry} {copy} onSaved={() => devFeedback.selectTarget(null)} />
  {/if}

  <div class="h-px bg-border"></div>
  <div class="flex flex-col gap-2">
    <div class="text-2xs font-medium text-muted-foreground">Agent Feedback</div>
    <div class="flex flex-wrap gap-1">
      {#each INTENTS as item (item.id)}
        <button
          type="button"
          class="h-7 cursor-pointer rounded-control border px-2.5 text-xs {intent === item.id
            ? 'border-primary bg-primary font-semibold text-primary-foreground'
            : 'border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground'}"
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
      class="w-full resize-y rounded-control border border-input bg-background px-2.5 py-2 font-sans text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-ring"
      bind:value={note}
      onpaste={(e) => void onPaste(e)}></textarea>
    <PopoverShotChips
      shots={shotsState.shots}
      onRemove={(id: string) => (shotsState = removePendingShot(shotsState, id))}
    />
    <div class="flex justify-end gap-1.5">
      {#if devFeedback.canCapture}
        <button
          type="button"
          class="inline-flex h-7 cursor-pointer items-center gap-1 rounded-control border border-border bg-transparent px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          onclick={() => void captureElementShot()}
        >
          {#if shotsState.shots.length > 0}
            <Icon name="plus" size={12} strokeWidth={2.2} />
            <span>Add shot</span>
          {:else}
            <span>Shot</span>
          {/if}
        </button>
      {/if}
      <button
        type="button"
        aria-pressed={later}
        class="h-7 cursor-pointer rounded-control border px-2.5 text-xs {later
          ? 'border-primary bg-primary font-semibold text-primary-foreground'
          : 'border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground'}"
        onclick={() => (later = !later)}
      >
        Later
      </button>
      <button
        type="button"
        disabled={saving}
        class="h-7 cursor-pointer rounded-control border border-transparent bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        onclick={() => void submitFeedback()}
      >
        {later ? "Park later" : "Add issue"}
      </button>
    </div>
  </div>
</div>
