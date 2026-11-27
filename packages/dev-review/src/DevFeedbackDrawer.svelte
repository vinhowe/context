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

<div data-dev-overlay="true" class="dr-drawer">
  <div class="dr-drawer-head">
    <span>Issues ({devFeedback.openPins.length})</span>
    <button
      type="button"
      aria-label="Close issues drawer"
      class="dr-close"
      onclick={() => {
        devFeedback.drawerOpen = false;
      }}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6">
        <path d="M4 4l8 8M12 4l-8 8" stroke-linecap="round" />
      </svg>
    </button>
  </div>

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

  {#if devFeedback.openPins.length === 0}
    <p class="dr-empty">Toggle Inspect (Alt+Shift+I) to pin an element, or type above.</p>
  {:else}
    <ul class="dr-list">
      {#each devFeedback.openPins as pin (pin.id)}
        <li class="dr-item">
          <div class="dr-item-body">
            <span class="dr-intent">{pin.status === "later" ? "later" : pin.intent}</span>
            {#if pin.svelteLoc ?? pin.selector}
              <span class="dr-item-loc">{pin.svelteLoc ?? pin.selector}</span>
            {/if}
            {#if pin.attachmentCount}
              <span class="dr-item-loc">[{pin.attachmentCount} img]</span>
            {/if}
            <p class="dr-note">{pin.note}</p>
          </div>
          <button
            type="button"
            aria-label="Dismiss issue"
            class="dr-del"
            onclick={() => void devFeedback.deletePin(pin.id)}
          >
            ×
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .dr-drawer {
    position: fixed;
    bottom: 56px;
    right: 8px;
    z-index: 9994;
    width: min(380px, calc(100vw - 16px));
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
    box-sizing: border-box;
  }
  .dr-drawer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 12px;
    font-weight: 500;
    margin-bottom: 8px;
  }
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
  .dr-close {
    border: none;
    background: transparent;
    color: #a1a1aa;
    cursor: pointer;
    padding: 4px;
    border-radius: 5px;
  }
  .dr-close:hover {
    background: #27272a;
    color: #fff;
  }
  .dr-empty {
    margin: 0;
    padding: 12px 0;
    text-align: center;
    font-size: 12px;
    color: #a1a1aa;
  }
  .dr-list {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 256px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .dr-item {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    border-radius: 8px;
    border: 1px solid #27272a;
    background: rgba(24, 24, 27, 0.8);
    padding: 8px;
    font-size: 12px;
  }
  .dr-item-body {
    min-width: 0;
  }
  .dr-intent {
    border-radius: 4px;
    background: #27272a;
    padding: 2px 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10px;
    text-transform: uppercase;
    color: #fcd34d;
  }
  .dr-item-loc {
    margin-left: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10px;
    color: #a1a1aa;
  }
  .dr-note {
    margin: 4px 0 0;
    color: #e4e4e7;
  }
  .dr-del {
    border: none;
    background: transparent;
    color: #71717a;
    font-size: 16px;
    line-height: 1;
    cursor: pointer;
    padding: 2px 6px;
    border-radius: 4px;
  }
  .dr-del:hover {
    background: #27272a;
    color: #f87171;
  }
</style>
