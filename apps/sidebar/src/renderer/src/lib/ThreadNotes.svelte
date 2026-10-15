<script lang="ts">
  // A thread's notes, at its top (docs/outline.md): the thread's plan, in its own words, foregrounded
  // and whole (scrolling on its own when long). b, or a double-click, edits them in place with the
  // full editor, back where you were in them (notesplace.ts); there :due, :commit, :pin … on a line
  // make it an entry (promote.ts). ⤢ (or :notes) opens them in a window of their own. Empty, a quiet
  // line says how to start. Then a quiet line: below it, what's filed in the thread, captured.
  import { cancelEdit, editBody, keepEditing, saveNotes } from "./edit";
  import type { EditorView } from "@codemirror/view";
  import type { VimMode } from "./editor";
  import { notesHtml } from "./notelinks";
  import { onLine } from "./promote";
  import { keepNotesPlace, notesPlace } from "./notesplace";
  import { goToEntry } from "./goto";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { tally } from "./tally";
  import { ui } from "./ui.svelte";
  import { view } from "./view.svelte";
  import Editor from "./Editor.svelte";
  import Keys from "./Keys.svelte";
  import Maximize2 from "@lucide/svelte/icons/maximize-2";

  // (The notes alone: the name stays the header, changed with :rename.)
  const save = (notes: string): void => void saveNotes(notes);
  /** :due, :commit, :pin … on a line: the line as an entry (promote.ts). */
  const asEntry = (command: string, v: EditorView): void => {
    if (view.current) void onLine(command, v, view.current);
  };
  const setMode = (m: VimMode): void => {
    ui.vimMode = m;
  };
  const leaving = (at: number): void => {
    if (view.current) keepNotesPlace(view.current.id, at);
  };
  const editing = $derived(ui.editing?.kind === "body" && ui.editing.id === view.current?.id);
  /** The notes, their links drawn as the entries are now (read again at each change to the log). */
  const html = $derived.by(() => {
    track(store.rev);
    return notesHtml(store.model, view.body);
  });
  /** A click on a link to an entry follows it. */
  function follow(e: MouseEvent): void {
    const a = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-entry]");
    const id = a?.dataset.entry;
    if (!id) return;
    e.preventDefault();
    void goToEntry(id);
  }
</script>

{#if view.current && !view.over}
  <section class="group relative shrink-0 border-t border-border px-2 pt-1 pb-1">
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
        online={asEntry}
        onplace={leaving}
      />
    {:else if view.body}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="prose-entry scroll-quiet max-h-[40vh] overflow-y-auto text-xs/relaxed text-foreground/90"
        use:tally={["edit.notes", "dblclick"]}
        ondblclick={editBody}
        onclick={follow}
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
