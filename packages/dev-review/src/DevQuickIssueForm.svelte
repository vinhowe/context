<script lang="ts">
  import { isVideoAssetExt } from "@context/issues/core";
  import { Icon } from "@context/ui";
  import { onMount } from "svelte";
  import { devFeedback } from "./feedback.svelte";
  import { bakePendingShots, readImageFiles } from "./pending-shots.ts";
  import { quickDraft } from "./quick-draft.svelte.ts";
  import type { NormBox, ShotMode } from "./shot-annotate.ts";
  import ShotPreview from "./ShotPreview.svelte";
  import ShotStrip from "./ShotStrip.svelte";
  import { cycleContainerTab, readPastedImages } from "./transport.ts";

  let saving = $state(false);
  let formEl: HTMLFormElement | undefined = $state();
  let inputEl: HTMLInputElement | undefined = $state();
  let fileInputEl: HTMLInputElement | undefined = $state();

  const activeShot = $derived(quickDraft.activeShot);

  onMount(() => {
    inputEl?.focus();
  });

  async function onPaste(e: ClipboardEvent): Promise<void> {
    const pasted = await readPastedImages(e);
    if (pasted.length > 0) {
      quickDraft.cancelReplace();
      quickDraft.appendMany(pasted);
    }
  }

  async function onFilesPicked(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    if (!input.files?.length) return;
    const picked = await readImageFiles(input.files);
    input.value = "";
    if (picked.length > 0) quickDraft.appendMany(picked);
  }

  async function addWindowShot(): Promise<void> {
    quickDraft.cancelReplace();
    if (!devFeedback.canCapture) {
      fileInputEl?.click();
      return;
    }
    const shot = await devFeedback.captureScreenshot();
    if (shot) quickDraft.append(shot);
  }

  function addRegionShot(): void {
    quickDraft.cancelReplace();
    devFeedback.startRegionCapture("screenshot", true);
  }

  function addVideoShot(): void {
    quickDraft.cancelReplace();
    devFeedback.startRegionCapture("video", true);
  }

  async function replaceActiveShot(): Promise<void> {
    const current = quickDraft.activeShot;
    if (!current) return;
    if (isVideoAssetExt(current.image.ext)) {
      if (!devFeedback.canCaptureVideo) return;
      quickDraft.beginReplace(current.id);
      devFeedback.startRegionCapture("video", true);
      return;
    }
    if (!devFeedback.canCapture) {
      quickDraft.beginReplace(current.id);
      fileInputEl?.click();
      return;
    }
    const shot = await devFeedback.captureScreenshot();
    if (shot) quickDraft.replaceImage(current.id, shot);
  }

  async function submitQuick(): Promise<void> {
    if (!quickDraft.note.trim() || saving) return;
    saving = true;
    try {
      const baked = await bakePendingShots(quickDraft.shots);
      await devFeedback.addQuickIssue(quickDraft.note, {
        later: quickDraft.later,
        ...(baked.length > 0 ? { images: baked } : {}),
      });
      quickDraft.reset();
    } finally {
      saving = false;
    }
  }

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      devFeedback.drawerOpen = false;
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submitQuick();
    } else if (e.key === "Tab") {
      cycleContainerTab(e, formEl);
    }
  }

  $effect(() => {
    const form = formEl;
    if (!form) return;
    form.addEventListener("keydown", onKeydown);
    return () => form.removeEventListener("keydown", onKeydown);
  });
</script>

<form
  bind:this={formEl}
  class="mb-2.5 flex flex-col gap-1.5"
  onsubmit={(e) => {
    e.preventDefault();
    void submitQuick();
  }}
  onpaste={(e) => {
    if (e.target !== inputEl) void onPaste(e);
  }}
>
  <input
    bind:this={inputEl}
    type="text"
    placeholder="File an issue or idea (⌘Enter to add, paste images)"
    class="h-7.5 w-full rounded-control border border-input bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-ring"
    bind:value={quickDraft.note}
    onpaste={(e) => void onPaste(e)}
  />
  <input
    bind:this={fileInputEl}
    type="file"
    accept="image/*"
    multiple
    class="hidden"
    tabindex={-1}
    aria-hidden="true"
    onchange={(e) => void onFilesPicked(e)}
    oncancel={() => quickDraft.cancelReplace()}
  />
  {#if quickDraft.count > 0 && activeShot}
    <ShotStrip
      shots={quickDraft.shots}
      activeId={activeShot.id}
      canCapture={devFeedback.canCapture}
      onSelect={(id: string) => quickDraft.select(id)}
      onRemove={(id: string) => quickDraft.remove(id)}
      onAdd={() => void addWindowShot()}
    />
    <ShotPreview
      image={activeShot.image}
      boxes={activeShot.boxes}
      mode={activeShot.mode}
      onBoxesChange={(next: NormBox[]) => quickDraft.setBoxes(activeShot.id, next)}
      onModeChange={(next: ShotMode) => quickDraft.setMode(activeShot.id, next)}
      onRemove={() => quickDraft.remove(activeShot.id)}
      onReplace={devFeedback.canCapture || !isVideoAssetExt(activeShot.image.ext)
        ? () => void replaceActiveShot()
        : undefined}
    />
  {/if}
  <div class="flex items-center gap-1">
    {#if devFeedback.canCapture}
      <button
        type="button"
        class="inline-flex h-6 cursor-pointer items-center gap-1 whitespace-nowrap rounded-control border border-border bg-transparent px-1.5 text-2xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        data-add-shot-btn="true"
        title={quickDraft.count > 0 ? "Capture and attach another screenshot" : "Capture a screenshot of this window"}
        onclick={() => void addWindowShot()}
      >
        {#if quickDraft.count > 0}
          <Icon name="plus" size={12} strokeWidth={2.2} />
          <span>Add shot</span>
        {:else}
          <Icon name="camera" size={12} />
          <span>Shot</span>
        {/if}
      </button>
      <button
        type="button"
        class="inline-flex h-6 cursor-pointer items-center gap-1 whitespace-nowrap rounded-control border border-border bg-transparent px-1.5 text-2xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        data-add-region-btn="true"
        title="Drag a region on the page to attach a highlighted screenshot"
        onclick={addRegionShot}
      >
        <Icon name="scan" size={12} />
        <span>Region</span>
      </button>
    {:else}
      <button
        type="button"
        class="inline-flex h-6 cursor-pointer items-center gap-1 whitespace-nowrap rounded-control border border-border bg-transparent px-1.5 text-2xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        data-add-shot-btn="true"
        title="Attach image files (or paste with ⌘V)"
        onclick={() => fileInputEl?.click()}
      >
        <Icon name="plus" size={12} strokeWidth={2.2} />
        <span>{quickDraft.count > 0 ? "Add image" : "Image"}</span>
      </button>
    {/if}
    {#if devFeedback.canCaptureVideo}
      <button
        type="button"
        class="inline-flex h-6 cursor-pointer items-center gap-1 whitespace-nowrap rounded-control border border-border bg-transparent px-1.5 text-2xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        title="Record a short cropped video of an area"
        onclick={addVideoShot}
      >
        <Icon name="video" size={12} />
        <span>Video</span>
      </button>
    {/if}
    <span class="flex-1"></span>
    <button
      type="button"
      aria-pressed={quickDraft.later}
      class="h-6 cursor-pointer whitespace-nowrap rounded-control border px-2 text-2xs {quickDraft.later
        ? 'border-primary bg-primary font-semibold text-primary-foreground'
        : 'border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground'}"
      onclick={() => (quickDraft.later = !quickDraft.later)}
    >
      Later
    </button>
    <button
      type="submit"
      disabled={saving || !quickDraft.note.trim()}
      class="h-6 cursor-pointer rounded-control bg-primary px-2.5 text-2xs font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-default disabled:opacity-40"
    >
      {quickDraft.later ? "Park" : "Add"}
    </button>
  </div>
</form>
