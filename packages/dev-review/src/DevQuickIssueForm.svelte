<script lang="ts">
  import { isVideoAssetExt } from "@context/issues/core";
  import { onMount } from "svelte";
  import DrIcon from "./DrIcon.svelte";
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
  class="dr-quick"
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
    class="dr-input"
    bind:value={quickDraft.note}
    onpaste={(e) => void onPaste(e)}
  />
  <input
    bind:this={fileInputEl}
    type="file"
    accept="image/*"
    multiple
    class="dr-file-hidden"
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
  <div class="dr-quick-row">
    {#if devFeedback.canCapture}
      <button
        type="button"
        class="dr-chip dr-chip-icon"
        data-add-shot-btn="true"
        title={quickDraft.count > 0 ? "Capture and attach another screenshot" : "Capture a screenshot of this window"}
        onclick={() => void addWindowShot()}
      >
        {#if quickDraft.count > 0}
          <DrIcon name="plus" strokeWidth={2.2} />
          <span>Add shot</span>
        {:else}
          <DrIcon name="camera" />
          <span>Shot</span>
        {/if}
      </button>
      <button
        type="button"
        class="dr-chip dr-chip-icon"
        data-add-region-btn="true"
        title="Drag a region on the page to attach a highlighted screenshot"
        onclick={addRegionShot}
      >
        <DrIcon name="scan" />
        <span>Region</span>
      </button>
    {:else}
      <button
        type="button"
        class="dr-chip dr-chip-icon"
        data-add-shot-btn="true"
        title="Attach image files (or paste with ⌘V)"
        onclick={() => fileInputEl?.click()}
      >
        <DrIcon name="plus" strokeWidth={2.2} />
        <span>{quickDraft.count > 0 ? "Add image" : "Image"}</span>
      </button>
    {/if}
    {#if devFeedback.canCaptureVideo}
      <button
        type="button"
        class="dr-chip dr-chip-icon"
        title="Record a short cropped video of an area"
        onclick={addVideoShot}
      >
        <DrIcon name="video" />
        <span>Video</span>
      </button>
    {/if}
    <span class="dr-row-spacer"></span>
    <button
      type="button"
      aria-pressed={quickDraft.later}
      class="dr-chip {quickDraft.later ? 'dr-chip-active' : ''}"
      onclick={() => (quickDraft.later = !quickDraft.later)}
    >
      Later
    </button>
    <button type="submit" disabled={saving || !quickDraft.note.trim()} class="dr-add">
      {quickDraft.later ? "Park" : "Add"}
    </button>
  </div>
</form>

<style>
  .dr-quick {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-bottom: 10px;
  }
  .dr-file-hidden {
    display: none;
  }
  .dr-input {
    width: 100%;
    height: 30px;
    box-sizing: border-box;
    border-radius: 6px;
    border: 1px solid #3f3f46;
    background: #18181b;
    color: #f4f4f5;
    font-size: 12px;
    padding: 0 8px;
    outline: none;
  }
  .dr-quick-row {
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .dr-row-spacer {
    flex: 1;
  }
  .dr-chip {
    height: 24px;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid #3f3f46;
    background: transparent;
    color: #d4d4d8;
    font-family: inherit;
    font-size: 11px;
    cursor: pointer;
    white-space: nowrap;
  }
  .dr-chip:hover {
    background: #27272a;
    color: #ffffff;
  }
  .dr-chip-icon {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 7px;
  }
  .dr-chip-active {
    background: #f4f4f5;
    color: #09090b;
    border-color: #f4f4f5;
    font-weight: 600;
  }
  .dr-add {
    height: 24px;
    padding: 0 10px;
    border-radius: 6px;
    border: none;
    background: #f4f4f5;
    color: #09090b;
    font-family: inherit;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }
  .dr-add:disabled {
    opacity: 0.4;
    cursor: default;
  }
</style>
