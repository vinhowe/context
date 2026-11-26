<script lang="ts">
  import type { CopyReviewAdapter } from "./copy-store.svelte";
  import type { CopyEntry } from "./toml.js";

  interface Props {
    copyId: string;
    copyEntry: CopyEntry;
    copy: CopyReviewAdapter;
    onSaved: () => void;
  }

  const { copyId, copyEntry, copy, onSaved }: Props = $props();

  let draftTemplate = $state("");
  let draftVariants = $state<Record<string, string>>({});
  let saving = $state(false);

  $effect(() => {
    const nextEntry = copyEntry;
    draftTemplate = nextEntry.template ?? "";
    draftVariants = nextEntry.variants ? { ...nextEntry.variants } : {};
  });

  async function saveCopy(status: "draft" | "approved"): Promise<void> {
    saving = true;
    try {
      const hasVariants = copyEntry.variants !== undefined;
      await copy.saveEntry(copyId, {
        status,
        ...(hasVariants ? { variants: { ...draftVariants } } : { template: draftTemplate }),
      });
      onSaved();
    } finally {
      saving = false;
    }
  }
</script>

<div class="dr-divider"></div>
<div class="dr-section">
  <div class="dr-label">Copy Provenance</div>
  {#if copyEntry.variants}
    {#each Object.keys(draftVariants) as key (key)}
      <label class="dr-variant-field">
        <span>{key}</span>
        <input type="text" class="dr-input" bind:value={draftVariants[key]} />
      </label>
    {/each}
  {:else}
    <input type="text" class="dr-input" bind:value={draftTemplate} />
  {/if}
  <div class="dr-actions">
    <button type="button" disabled={saving} class="dr-btn dr-btn-ghost" onclick={() => void saveCopy("draft")}>
      Save draft
    </button>
    <button type="button" disabled={saving} class="dr-btn dr-btn-approve" onclick={() => void saveCopy("approved")}>
      Approve copy
    </button>
  </div>
</div>

<style>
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
  .dr-variant-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 10px;
    color: #a1a1aa;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .dr-input {
    width: 100%;
    height: 28px;
    box-sizing: border-box;
    border-radius: 6px;
    border: 1px solid #3f3f46;
    background: #18181b;
    color: #f4f4f5;
    font-size: 12px;
    padding: 0 10px;
    outline: none;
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
  .dr-btn-ghost {
    border-color: #3f3f46;
    background: transparent;
    color: #e4e4e7;
  }
  .dr-btn-ghost:hover {
    background: #27272a;
  }
  .dr-btn-approve {
    background: #059669;
    color: #fff;
  }
  .dr-btn-approve:hover {
    background: #10b981;
  }
</style>
