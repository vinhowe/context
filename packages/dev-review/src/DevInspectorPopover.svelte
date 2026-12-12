<script lang="ts">
  import { Icon, watch } from "@context/ui";
  import Copy from "./Copy.svelte";
  import { copyText } from "./copy-ref.ts";
  import { type CopyReviewAdapter, getCopyStore } from "./copy-store.svelte";
  import { createReactiveShots, devFeedback, type FeedbackIntent } from "./feedback.svelte";
  import { computePopoverPosition, paddedCaptureRect, type InspectedTarget } from "./inspect";
  import { cycleContainerTab, readPastedImages } from "./transport.ts";
  import { DEV_BTN } from "./ui-classes.ts";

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
  const copyStore = getCopyStore();
  const dialogLabel = $derived(copyText(copyStore, "dev.inspector.dialog_label").text);
  const closeLabel = $derived(copyText(copyStore, "dev.inspector.close_label").text);
  const notePlaceholder = $derived(copyText(copyStore, "dev.inspector.note_placeholder").text);

  const copyEntry = $derived(copy && target.copyId ? copy.entry(target.copyId) : undefined);

  let intent = $state<FeedbackIntent>("change");
  let note = $state("");
  let later = $state(false);
  const shots = createReactiveShots();
  let saving = $state(false);
  let draftTemplate = $state("");
  let draftVariants = $state<Record<string, string>>({});
  let popoverEl: HTMLDialogElement | undefined = $state();
  let noteEl: HTMLTextAreaElement | undefined = $state();

  $effect(() => {
    const _key = target.selector;
    intent = "change";
    note = "";
    later = false;
    shots.reset();
    queueMicrotask(() => noteEl?.focus());
  });

  watch(
    () => copyEntry,
    (nextEntry) => {
      draftTemplate = nextEntry?.template ?? "";
      draftVariants = nextEntry?.variants ? { ...nextEntry.variants } : {};
    },
  );

  const popoverPos = $derived(computePopoverPosition(target.rect, Boolean(copyEntry)));

  async function saveCopy(status: "draft" | "approved"): Promise<void> {
    if (!copy || !copyEntry || !target.copyId || saving) return;
    saving = true;
    try {
      const hasVariants = copyEntry.variants !== undefined;
      await copy.saveEntry(target.copyId, {
        status,
        ...(hasVariants ? { variants: { ...draftVariants } } : { template: draftTemplate }),
      });
      devFeedback.selectTarget(null);
    } finally {
      saving = false;
    }
  }

  async function onPaste(e: ClipboardEvent): Promise<void> {
    const pasted = await readPastedImages(e);
    if (pasted.length > 0) shots.appendMany(pasted);
  }

  async function captureElementShot(): Promise<void> {
    const shot = await devFeedback.captureScreenshot(paddedCaptureRect(target.rect));
    if (shot) shots.append(shot);
  }

  async function submitFeedback(): Promise<void> {
    if (saving) return;
    saving = true;
    try {
      const images = shots.shots.map((s) => s.image);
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

<dialog
  bind:this={popoverEl}
  open
  data-dev-overlay="true"
  tabindex="-1"
  aria-label={dialogLabel}
  class="fixed z-95 m-0 flex w-[min(360px,calc(100vw-16px))] flex-col gap-2.5 rounded-popover border border-border bg-popover/95 p-3 font-sans text-popover-foreground shadow-xl backdrop-blur-md"
  style="left: {popoverPos.x}px; top: {popoverPos.y}px;"
  onkeydown={onKeydown}
>
  <div class="flex items-start justify-between gap-2">
    <div class="min-w-0">
      <div class="truncate font-mono text-2xs text-foreground">{target.svelteLoc ?? target.selector}</div>
      {#if target.copyId}
        <div class="mt-0.5 font-mono text-3xs text-warning">
          <Copy id="dev.inspector.copy_meta" params={{ id: target.copyId, status: copyEntry?.status ?? "draft" }} />
        </div>
      {/if}
    </div>
    <button
      type="button"
      aria-label={closeLabel}
      class="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-control text-muted-foreground hover:bg-accent hover:text-accent-foreground"
      onclick={() => devFeedback.selectTarget(null)}
    >
      <Icon name="x" size={14} strokeWidth={1.8} />
    </button>
  </div>

  {#if copy && copyEntry && target.copyId}
    <div class="h-px bg-border"></div>
    <div class="flex flex-col gap-2">
      <div class="text-2xs font-medium text-muted-foreground"><Copy id="dev.copy_review.provenance_heading" /></div>
      {#if copyEntry.variants}
        {#each Object.keys(draftVariants) as key (key)}
          <label class="flex flex-col gap-1 font-mono text-3xs text-muted-foreground">
            <span>{key}</span>
            <input
              type="text"
              class="h-7 w-full rounded-control border border-input bg-background px-2.5 font-sans text-xs text-foreground outline-none focus:border-ring"
              bind:value={draftVariants[key]}
            />
          </label>
        {/each}
      {:else}
        <input
          type="text"
          class="h-7 w-full rounded-control border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
          bind:value={draftTemplate}
        />
      {/if}
      <div class="flex justify-end gap-1.5">
        <button
          type="button"
          disabled={saving}
          class="h-7 cursor-pointer rounded-control border border-border bg-transparent px-2.5 text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
          onclick={() => void saveCopy("draft")}
        >
          <Copy id="dev.copy_review.save_draft" />
        </button>
        <button
          type="button"
          disabled={saving}
          class="h-7 cursor-pointer rounded-control border border-transparent bg-success px-2.5 text-xs font-medium text-primary-foreground hover:bg-success/90 disabled:opacity-50"
          onclick={() => void saveCopy("approved")}
        >
          <Copy id="dev.copy_review.approve_copy" />
        </button>
      </div>
    </div>
  {/if}

  <div class="h-px bg-border"></div>
  <div class="flex flex-col gap-2">
    <div class="text-2xs font-medium text-muted-foreground"><Copy id="dev.inspector.feedback_heading" /></div>
    <div class="flex flex-wrap gap-1">
      {#each INTENTS as item (item.id)}
        <button type="button" class={DEV_BTN.mdToggle(intent === item.id)} onclick={() => (intent = item.id)}>
          {item.label}
        </button>
      {/each}
    </div>
    <textarea
      bind:this={noteEl}
      rows="2"
      placeholder={notePlaceholder}
      class="w-full resize-y rounded-control border border-input bg-background px-2.5 py-2 font-sans text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-ring"
      bind:value={note}
      onpaste={(e) => void onPaste(e)}></textarea>
    {#if shots.shots.length > 0}
      <div class="flex flex-wrap gap-1">
        {#each shots.shots as shot, idx (shot.id)}
          <button
            type="button"
            class="inline-flex h-5.5 cursor-pointer items-center gap-1 rounded-sm border border-border bg-muted/60 px-1.5 text-2xs text-foreground hover:border-destructive hover:text-destructive"
            aria-label="Remove shot {idx + 1}"
            onclick={() => shots.remove(shot.id)}
          >
            <Copy id="dev.shot.chip_label" params={{ index: idx + 1, ext: shot.image.ext }} />
            <Icon name="x" size={11} />
          </button>
        {/each}
      </div>
    {/if}
    <div class="flex justify-end gap-1.5">
      {#if devFeedback.canCapture}
        <button type="button" class={DEV_BTN.md} onclick={() => void captureElementShot()}>
          {#if shots.count > 0}
            <Icon name="plus" size={12} />
            <Copy id="dev.shot.add_shot" />
          {:else}
            <Copy id="dev.shot.shot" />
          {/if}
        </button>
      {/if}
      <button type="button" aria-pressed={later} class={DEV_BTN.mdToggle(later)} onclick={() => (later = !later)}>
        <Copy id="dev.issue.later" />
      </button>
      <button type="button" disabled={saving} class={DEV_BTN.mdPrimary} onclick={() => void submitFeedback()}>
        {later ? "Park later" : "Add issue"}
      </button>
    </div>
  </div>
</dialog>
