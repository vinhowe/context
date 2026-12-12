<script lang="ts">
  // Inline-editable title inside the zoomed thread header pod: click an existing title to rename
  // it (or clear it to demote back to a plain bullet), or click "Add title…" on an unnamed zoomed
  // entry to name it without leaving the view.
  import { tick } from "svelte";
  import { Copy } from "@context/dev-review";
  import { Tooltip, afterFocusLoss } from "@context/ui";
  import type { Entry } from "$shared/model";
  import { copyPlain } from "./copy";
  import { canModifyThread, clearThreadTitle, renameThreadEntry } from "./thread-ops";
  import { focusRoot } from "./ui.svelte";
  import { used } from "./usage";

  const {
    entry,
    name,
    dim = false,
  }: {
    entry: Entry;
    name: { text: string; derived: boolean } | null;
    dim?: boolean;
  } = $props();

  const canEdit = $derived(canModifyThread(entry));
  let editing = $state(false);
  let draft = $state("");
  let inputEl = $state<HTMLInputElement>();
  let skipBlur = false;

  async function startEdit(): Promise<void> {
    if (!canEdit) return;
    draft = entry.title ?? "";
    editing = true;
    await tick();
    inputEl?.focus();
    inputEl?.select();
  }

  async function commit(): Promise<void> {
    if (!editing) return;
    editing = false;
    const trimmed = draft.trim();
    if (!trimmed) {
      if (entry.title && (await clearThreadTitle(entry))) used("thread.rename", "click");
    } else if (trimmed !== entry.title) {
      if (await renameThreadEntry(entry, trimmed)) used("thread.rename", "click");
    }
    focusRoot();
  }

  function cancel(): void {
    skipBlur = true;
    editing = false;
    focusRoot();
    queueMicrotask(() => {
      skipBlur = false;
    });
  }

  function onkeydown(e: KeyboardEvent): void {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  }
</script>

{#if editing}
  <input
    bind:this={inputEl}
    bind:value={draft}
    type="text"
    aria-label={copyPlain("sidebar.header.edit_title_tooltip")}
    placeholder={copyPlain("sidebar.header.add_title")}
    class="h-6 min-w-20 flex-1 rounded-sm bg-muted/60 px-1.5 font-sans text-xs font-medium text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
    {onkeydown}
    onblur={(e) => {
      afterFocusLoss(inputEl, e, () => {
        if (!skipBlur) void commit();
      });
    }}
  />
{:else if canEdit}
  <Tooltip label={copyPlain("sidebar.header.edit_title_tooltip")} side="bottom" align="start">
    <h1 class="min-w-0 font-sans text-xs font-medium">
      <button
        type="button"
        tabindex={-1}
        class="ui-trim flex max-w-full cursor-text items-center truncate rounded-sm px-1 py-0.5 text-left transition-colors hover:bg-muted/70 {!name
          ? 'text-muted-foreground/60'
          : dim
            ? 'text-muted-foreground'
            : 'text-foreground'}"
        onclick={() => void startEdit()}
      >
        {#if name}
          <span class="truncate">{name.text}</span>
        {:else}
          <Copy id="sidebar.header.add_title" />
        {/if}
      </button>
    </h1>
  </Tooltip>
{:else}
  <h1
    class="ui-trim min-w-0 truncate font-sans text-xs font-medium {dim || name?.derived
      ? 'text-muted-foreground'
      : 'text-foreground'}"
  >
    {name?.text ?? ""}
  </h1>
{/if}
