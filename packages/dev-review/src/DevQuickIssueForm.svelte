<script lang="ts">
  import { devFeedback } from "./feedback.svelte";
  import { readPastedImage, type ReviewImageInput } from "./transport.ts";

  let draftNote = $state("");
  let later = $state(false);
  let image = $state<ReviewImageInput | null>(null);
  let saving = $state(false);

  async function onPaste(e: ClipboardEvent): Promise<void> {
    const pasted = await readPastedImage(e);
    if (pasted) image = pasted;
  }

  async function captureWindowShot(): Promise<void> {
    const shot = await devFeedback.captureScreenshot();
    if (shot) image = shot;
  }

  async function submitQuick(): Promise<void> {
    if (!draftNote.trim() || saving) return;
    saving = true;
    try {
      await devFeedback.addQuickIssue(draftNote, { later, ...(image ? { image } : {}) });
      draftNote = "";
      later = false;
      image = null;
    } finally {
      saving = false;
    }
  }
</script>

<div class="dr-quick">
  <input
    type="text"
    placeholder="File a bug or future idea (paste image to attach)"
    class="dr-input"
    bind:value={draftNote}
    onpaste={(e) => void onPaste(e)}
    onkeydown={(e) => {
      if (e.key === "Enter") void submitQuick();
    }}
  />
  <div class="dr-quick-row">
    {#if image}
      <button type="button" class="dr-chip" onclick={() => (image = null)}>Image ({image.ext}) ×</button>
    {:else if devFeedback.canCapture}
      <button type="button" class="dr-chip" onclick={() => void captureWindowShot()}>Shot</button>
    {/if}
    <button
      type="button"
      aria-pressed={later}
      class="dr-chip {later ? 'dr-chip-active' : ''}"
      onclick={() => (later = !later)}
    >
      Later
    </button>
    <button type="button" disabled={saving || !draftNote.trim()} class="dr-add" onclick={() => void submitQuick()}>
      {later ? "Park" : "Add"}
    </button>
  </div>
</div>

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
