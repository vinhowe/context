<script lang="ts">
  import Copy from "./Copy.svelte";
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
