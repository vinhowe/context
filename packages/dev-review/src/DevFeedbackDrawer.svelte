<script lang="ts">
  import DevQuickIssueForm from "./DevQuickIssueForm.svelte";
  import { devFeedback } from "./feedback.svelte";
  import { overlayShortcutLabel } from "./shortcuts.ts";
  const keyI = overlayShortcutLabel("I");
</script>

<div data-dev-overlay="true" class="dr-drawer">
  <div class="dr-drawer-head">
    <span>Issues ({devFeedback.openPins.length})</span>
    <div class="dr-head-actions">
      {#if devFeedback.canOpenTracker}
        <button
          type="button"
          class="dr-chip"
          onclick={() => {
            devFeedback.drawerOpen = false;
            devFeedback.openTracker();
          }}
        >
          Tracker
        </button>
      {/if}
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
  </div>

  <DevQuickIssueForm />

  {#if devFeedback.openPins.length === 0}
    <p class="dr-empty">Toggle Inspect ({keyI}) to pin an element, or type above.</p>
  {:else}
    <ul class="dr-list">
      {#each devFeedback.openPins as pin (pin.id)}
        <li class="dr-item">
          <div class="dr-item-body">
            <span class="dr-intent">{pin.status === "later" ? "later" : pin.intent}</span>
            {#if devFeedback.canOpenTracker}
              <button
                type="button"
                class="dr-id-link"
                onclick={() => {
                  devFeedback.drawerOpen = false;
                  devFeedback.openTracker(pin.id);
                }}
              >
                {pin.id}
              </button>
            {/if}
            {#if pin.svelteLoc ?? pin.selector}
              <span class="dr-item-loc">{pin.svelteLoc ?? pin.selector}</span>
            {/if}
            {#if pin.attachmentCount}
              <span class="dr-item-loc">[{pin.attachmentCount} attached]</span>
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
  .dr-drawer-head,
  .dr-head-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .dr-drawer-head {
    justify-content: space-between;
    font-size: 12px;
    font-weight: 500;
    margin-bottom: 8px;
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
  .dr-id-link {
    margin-left: 6px;
    border: none;
    background: transparent;
    padding: 0;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10px;
    color: #93c5fd;
    cursor: pointer;
  }
  .dr-id-link:hover {
    text-decoration: underline;
  }
  .dr-close,
  .dr-del {
    border: none;
    background: transparent;
    cursor: pointer;
    border-radius: 5px;
  }
  .dr-close {
    color: #a1a1aa;
    padding: 4px;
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
  .dr-intent,
  .dr-item-loc {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10px;
  }
  .dr-intent {
    border-radius: 4px;
    background: #27272a;
    padding: 2px 6px;
    text-transform: uppercase;
    color: #fcd34d;
  }
  .dr-item-loc {
    margin-left: 6px;
    color: #a1a1aa;
  }
  .dr-note {
    margin: 4px 0 0;
    color: #e4e4e7;
  }
  .dr-del {
    color: #71717a;
    font-size: 16px;
    line-height: 1;
    padding: 2px 6px;
  }
  .dr-del:hover {
    background: #27272a;
    color: #f87171;
  }
</style>
