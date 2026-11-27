<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Search } from "@lucide/svelte";
  import { tick } from "svelte";
  import type { ActionDescriptor } from "#lib/wasm/bridge";

  interface Props {
    open: boolean;
    search: (query: string) => ActionDescriptor[];
    onRun: (actionId: string) => void;
    onClose: () => void;
  }

  const { open, search, onRun, onClose }: Props = $props();

  const copyStore = getCopyStore();
  const placeholderCopy = $derived(copyText(copyStore, "palette.placeholder"));

  let query = $state("");
  let selectedIndex = $state(0);
  let inputEl: HTMLInputElement | undefined = $state();

  const results = $derived(open ? search(query) : []);

  $effect(() => {
    if (!open) return;
    query = "";
    selectedIndex = 0;
    void tick().then(() => inputEl?.focus());
  });

  $effect(() => {
    if (selectedIndex >= results.length) {
      selectedIndex = Math.max(0, results.length - 1);
    }
  });

  function execute(item: ActionDescriptor | undefined): void {
    if (!item?.enabled) return;
    onRun(item.id);
    onClose();
  }

  function handleKeyDown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (results.length > 0) selectedIndex = (selectedIndex + 1) % results.length;
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (results.length > 0) {
        selectedIndex = (selectedIndex - 1 + results.length) % results.length;
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      execute(results[selectedIndex]);
    }
  }
</script>

{#if open}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50 flex items-start justify-center bg-foreground/15 px-4 pt-[14vh] backdrop-blur-[2px]"
    onpointerdown={(e) => {
      if (e.target === e.currentTarget) onClose();
    }}
    onkeydown={handleKeyDown}
  >
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      class="flex w-full max-w-md flex-col overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface/95 p-1 shadow-xl backdrop-blur-xl"
    >
      <div class="flex h-9 items-center gap-2 border-b border-border px-2.5">
        <Search class="size-3.5 shrink-0 text-muted-foreground" />
        <input
          bind:this={inputEl}
          bind:value={query}
          type="text"
          placeholder={placeholderCopy.text}
          class="h-full w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
        />
        <kbd class="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          Esc
        </kbd>
      </div>

      <div class="max-h-72 overflow-y-auto pt-1" role="listbox">
        {#if results.length === 0}
          <div class="px-3 py-6 text-center text-xs text-muted-foreground">
            <Copy id="palette.empty" />
          </div>
        {:else}
          {#each results as item, idx (item.id)}
            {@const highlighted = idx === selectedIndex}
            <button
              type="button"
              role="option"
              aria-selected={highlighted}
              aria-disabled={!item.enabled}
              class="flex h-8 w-full items-center justify-between gap-2 rounded-md px-2.5 text-left text-xs transition-colors {highlighted
                ? 'bg-muted text-foreground'
                : 'text-foreground/90 hover:bg-muted/60'} {!item.enabled
                ? 'cursor-not-allowed opacity-45'
                : 'cursor-pointer'}"
              onmouseenter={() => {
                selectedIndex = idx;
              }}
              onclick={() => execute(item)}
            >
              <span class="flex min-w-0 items-center gap-2 truncate">
                <span class="truncate font-medium">
                  <Copy id={item.copy_id} />
                </span>
                {#if !item.enabled && item.disabled_reason_copy_id}
                  <span class="truncate text-[11px] text-muted-foreground">
                    <Copy id={item.disabled_reason_copy_id} />
                  </span>
                {/if}
              </span>

              <span class="flex shrink-0 items-center gap-2">
                <span class="text-[11px] text-muted-foreground">{item.category}</span>
                {#if item.shortcut}
                  <kbd
                    class="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                  >
                    {item.shortcut}
                  </kbd>
                {/if}
              </span>
            </button>
          {/each}
        {/if}
      </div>
    </div>
  </div>
{/if}
