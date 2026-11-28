<script lang="ts">
  import { onMount } from "svelte";
  import { devFeedback } from "./feedback.svelte";
  import { renderAnnotatedShot, type NormBox, type ShotMode } from "./shot-annotate.ts";
  import ShotPreview from "./ShotPreview.svelte";
  import { cycleContainerTab, readPastedImage, type ReviewImageInput } from "./transport.ts";

  let draftNote = $state("");
  let later = $state(false);
  let image = $state<ReviewImageInput | null>(null);
  let boxes = $state<NormBox[]>([]);
  let shotMode = $state<ShotMode>("highlight");
  let saving = $state(false);
  let formEl: HTMLFormElement | undefined = $state();
  let inputEl: HTMLInputElement | undefined = $state();

  $effect(() => {
    if (devFeedback.pendingShot) {
      image = devFeedback.pendingShot;
      boxes = [...devFeedback.pendingBoxes];
      shotMode = "highlight";
      devFeedback.pendingShot = null;
      devFeedback.pendingBoxes = [];
    }
  });

  onMount(() => {
    inputEl?.focus();
  });

  async function onPaste(e: ClipboardEvent): Promise<void> {
    const pasted = await readPastedImage(e);
    if (pasted) {
      image = pasted;
      boxes = [];
    }
  }

  async function captureWindowShot(): Promise<void> {
    const shot = await devFeedback.captureScreenshot();
    if (shot) {
      image = shot;
      boxes = [];
    }
  }

  async function submitQuick(): Promise<void> {
    if (!draftNote.trim() || saving) return;
    saving = true;
    try {
      const finalImage = image ? await renderAnnotatedShot(image, boxes, shotMode) : undefined;
      await devFeedback.addQuickIssue(draftNote, { later, ...(finalImage ? { image: finalImage } : {}) });
      draftNote = "";
      later = false;
      image = null;
      boxes = [];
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
</script>

<form
  bind:this={formEl}
  class="dr-quick"
  onsubmit={(e) => {
    e.preventDefault();
    void submitQuick();
  }}
  onkeydown={onKeydown}
>
  <input
    bind:this={inputEl}
    type="text"
    placeholder="File an issue or idea (⌘Enter to add, paste image)"
    class="dr-input"
    bind:value={draftNote}
    onpaste={(e) => void onPaste(e)}
  />
  {#if image}
    <ShotPreview
      {image}
      {boxes}
      mode={shotMode}
      onBoxesChange={(next: NormBox[]) => {
        boxes = next;
      }}
      onModeChange={(next: ShotMode) => {
        shotMode = next;
      }}
      onRemove={() => {
        image = null;
        boxes = [];
      }}
    />
  {/if}
  <div class="dr-quick-row">
    {#if devFeedback.canCapture}
      <button type="button" class="dr-chip" onclick={() => void captureWindowShot()}>
        {image ? "Retake" : "Shot"}
      </button>
    {/if}
    {#if devFeedback.canCaptureVideo}
      <button
        type="button"
        class="dr-chip"
        title="Record a short cropped video of an area"
        onclick={() => {
          devFeedback.drawerOpen = false;
          devFeedback.startRegionCapture("video");
        }}
      >
        Video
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
    <button type="submit" disabled={saving || !draftNote.trim()} class="dr-add">
      {later ? "Park" : "Add"}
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
    justify-content: flex-end;
    gap: 6px;
  }
  .dr-chip {
    height: 24px;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid #3f3f46;
    background: transparent;
    color: #d4d4d8;
    font-size: 11px;
    cursor: pointer;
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
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }
  .dr-add:disabled {
    opacity: 0.4;
    cursor: default;
  }
</style>
