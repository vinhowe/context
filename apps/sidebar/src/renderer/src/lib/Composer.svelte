<script lang="ts">
  // The entry box: CodeMirror with vim, where new entries are written. Below it, where the entry
  // will go and its stance; above it, the # picker while one is open.
  import { onDestroy, onMount } from "svelte";
  import type { Stance } from "$shared/model";
  import { compose, removeDest, submitComposer } from "./compose.svelte";
  import { createEditor, exitInsert, setDoc, type EditorHooks } from "./editor";
  import { mention, mentionKey, watchMention } from "./mention.svelte";
  import { toOutline } from "./selection.svelte";
  import { openSwitcher } from "./pickers";
  import { STANCE_TONE } from "./stance";
  import { focusRoot, ui } from "./ui.svelte";
  import Keys from "./Keys.svelte";
  import MentionPicker from "./MentionPicker.svelte";
  import ArrowRight from "@lucide/svelte/icons/arrow-right";
  import X from "@lucide/svelte/icons/x";

  let el: HTMLDivElement;

  /** ⌘1–⌘5 toggle the stance, ⌘0 clears it; ⌘T finds a thread to also file into, ⌘⇧T clears them. */
  const keys: EditorHooks["keys"] = [
    ...([1, 2, 3, 4, 5] as const).map((n: Stance) => ({
      key: `Mod-${n}`,
      run: () => ((compose.stance = compose.stance === n ? null : n), true),
    })),
    { key: "Mod-0", run: () => ((compose.stance = null), true) },
    { key: "Mod-t", run: () => (openSwitcher({ purpose: "dest" }), true) },
    { key: "Mod-Shift-t", run: () => ((compose.extra = []), true) },
  ];

  const hooks: EditorHooks = {
    submit: () => void submitComposer(),
    leave: toOutline,
    discard: () => {
      if (ui.composer) setDoc(ui.composer, "");
      focusRoot();
    },
    mode: (m) => (ui.vimMode = m),
    focus: (f) => {
      ui.composerFocused = f;
      if (!f) mention.at = null;
    },
    cursor: watchMention,
    keys,
  };

  /** Esc in an empty entry box goes straight to the outline (nothing to edit in normal mode). */
  function leaveIfEmpty(e: KeyboardEvent): boolean {
    if (e.key !== "Escape" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
    const composer = ui.composer;
    if (!composer || composer.state.doc.length > 0) return false;
    exitInsert(composer);
    toOutline();
    return true;
  }

  onMount(() => {
    ui.composer = createEditor(el, { placeholder: "Write an entry…", hooks });
    // Ahead of vim and CodeMirror: the # picker's keys while it's open, and Esc when empty.
    el.addEventListener(
      "keydown",
      (e) => {
        if (!mentionKey(e) && !leaveIfEmpty(e)) return;
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true },
    );
  });
  onDestroy(() => ui.composer?.destroy());
</script>

<footer class="relative shrink-0 border-t border-border px-2 pt-1.5 pb-1 {ui.composerFocused ? 'bg-muted/50' : ''}">
  <MentionPicker />
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div bind:this={el} class="max-h-40 min-h-[18px] overflow-y-auto" onclick={() => ui.composer?.focus()}></div>
  <div class="mt-1 flex min-w-0 flex-wrap items-center gap-1 text-[0.625rem] text-muted-foreground">
    <ArrowRight class="size-3 text-muted-foreground/70" />
    {#each compose.chips as d, i (d.id)}
      {#if d.extra}
        <button
          class="flex max-w-36 min-w-0 items-center gap-0.5 rounded-sm bg-muted py-px pr-0.5 pl-1 text-foreground/80 hover:bg-accent"
          title="Remove"
          onclick={() => removeDest(d.id)}
          ><span class="truncate">{d.title}</span><X class="size-3 shrink-0 opacity-60" /></button
        >
      {:else}
        <span
          class="max-w-36 truncate rounded-sm px-1 {i === 0
            ? 'bg-secondary text-primary'
            : 'bg-muted text-foreground/80'}">{d.title}</span
        >
      {/if}
    {:else}
      <span class="italic">no thread</span>
    {/each}
    {#if ui.composerFocused}
      <span class="flex items-center gap-1 px-1 text-muted-foreground/70"
        ><Keys keys="#" class="h-3.5" />thread or stance</span
      >
    {/if}
    <span class="flex-1"></span>
    {#if compose.stance}
      <button
        class="flex items-center gap-0.5 rounded-sm py-px pr-0.5 pl-1 tabular-nums hover:opacity-80 {STANCE_TONE[
          compose.stance
        ]}"
        title="Clear stance"
        onclick={() => (compose.stance = null)}>stance {compose.stance}<X class="size-3 opacity-60" /></button
      >
    {/if}
    {#if ui.composerFocused}<Keys keys="⌘↵" />{/if}
  </div>
</footer>
