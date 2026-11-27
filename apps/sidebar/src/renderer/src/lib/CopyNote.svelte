<script lang="ts">
  // The note ⌥-click opens on a line of the interface's copy (copyreview.ts): its words, to
  // change in place; ↵ keeps it as it is (unchanged) or says the new words, Esc leaves it.
  import { note } from "./noteopen.svelte";
  import { closeNote, say } from "./copyreview";

  let words = $derived(note.open?.text ?? "");
  const changed = $derived(!!note.open && words.trim() !== "" && words.trim() !== note.open.text);
  const done = (): void => {
    if (note.open) say(note.open.text, changed ? words.trim() : undefined);
  };
  const onkeydown = (e: KeyboardEvent): void => {
    e.stopPropagation();
    if (e.key === "Enter") done();
    else if (e.key === "Escape") closeNote();
  };
  /** The words selected, so typing replaces them (once the value's in). */
  const focusIn = (el: HTMLInputElement): void => {
    queueMicrotask(() => {
      el.focus();
      el.select();
    });
  };
</script>

{#if note.open}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="fixed inset-0 z-50" onclick={() => closeNote()}></div>
  <div
    class="fixed z-50 flex w-64 max-w-[calc(100vw-1rem)] flex-col gap-1 rounded-md border border-border bg-popover p-1.5 text-xs shadow-md"
    style:left="{Math.min(note.open.x, window.innerWidth - 264)}px"
    style:top="{note.open.y + 12}px"
  >
    <input
      use:focusIn
      bind:value={words}
      {onkeydown}
      class="min-w-0 rounded-sm border border-border bg-transparent px-1 py-0.5 text-foreground outline-none focus:border-ring"
    />
    <div class="flex items-center justify-end gap-1">
      <button class="rounded-sm px-1.5 py-0.5 text-muted-foreground hover:bg-muted" onclick={() => closeNote()}>
        Leave
      </button>
      <button class="rounded-sm bg-muted px-1.5 py-0.5 text-foreground hover:bg-accent" onclick={done}>
        {changed ? "Change" : "Keep"}
      </button>
    </div>
  </div>
{/if}
