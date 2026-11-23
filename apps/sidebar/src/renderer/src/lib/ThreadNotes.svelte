<script lang="ts">
  // A thread's text, at its top (docs/outliner.md, docs/outline.md): what it's about and its plan,
  // in its own words, foregrounded and whole (scrolling on its own when long); its name, if it has
  // one, is the header's. b, or a double-click, edits them in place with the
  // full editor, back where you were in them (notesplace.ts). ⤢ (or :notes) opens them in a window of
  // their own. Empty, a quiet line says how to start.
  import { cancelEdit, editBody, keepEditing, saveNotes } from "./edit";
  import type { VimMode } from "./editor";
  import { renderMarkdown } from "./md";
  import { withRefs } from "./refchips";
  import { followRef } from "./rowclick";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { keepNotesPlace, notesPlace } from "./notesplace";
  import { tally } from "./tally";
  import { ui } from "./ui.svelte";
  import { hasKeys, thisPane } from "./panes.svelte";
  import Editor from "./Editor.svelte";
  import Keys from "./Keys.svelte";
  import Maximize2 from "@lucide/svelte/icons/maximize-2";

  const pane = thisPane();
  const { view } = pane;

  // (Its text alone: a name that is its first line stays the header's, changed with :rename.)
  const save = (notes: string): void => void saveNotes(notes);
  const setMode = (m: VimMode): void => {
    ui.vimMode = m;
  };
  const leaving = (at: number): void => {
    if (view.current) keepNotesPlace(view.current.id, at);
  };
  /** The notes, references drawn as their entries are now (again at each change to the log). */
  const html = $derived.by(() => {
    track(store.rev);
    return renderMarkdown(withRefs(store.model, view.body));
  });
  const editing = $derived(hasKeys(pane) && ui.editing?.kind === "body" && ui.editing.id === view.current?.id);
</script>

{#if view.current && !view.over}
  <section class="group relative shrink-0 px-2 pt-0.5 pb-1.5">
    {#if editing}
      <!-- Where you were in them last (none: never been in them, so writing at their end). -->
      {@const place = notesPlace(view.current.id)}
      <Editor
        bind:this={ui.editor}
        doc={view.body}
        insert={place === undefined ? "end" : false}
        cursor={place}
        onsave={save}
        oncancel={cancelEdit}
        ondraft={keepEditing}
        onmode={setMode}
        onplace={leaving}
      />
    {:else if view.body}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="prose-entry scroll-quiet max-h-[40vh] overflow-y-auto text-sm/relaxed text-foreground"
        use:tally={["edit.notes", "dblclick"]}
        ondblclick={editBody}
        onclick={followRef}
      >
        <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by DOMPurify in md.ts -->
        {@html html}
      </div>
      <button
        class="absolute top-1 right-1.5 hidden rounded-sm p-0.5 text-muted-foreground group-hover:block hover:bg-muted hover:text-foreground"
        title="The notes in a window of their own (:notes)"
        onclick={() => view.current && window.sidebar.openWriting(view.current.id)}><Maximize2 class="size-3" /></button
      >
    {:else}
      <div class="flex items-center gap-1 text-[0.625rem] text-muted-foreground/70">
        <Keys keys="b" class="h-3.5" />notes
      </div>
    {/if}
  </section>
{/if}
