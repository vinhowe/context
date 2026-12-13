<script lang="ts">
  import { sidebar } from "$lib/ipc";
  import { Icon, Tooltip } from "@context/ui";
  // A thread's text, at its top (docs/outliner.md, docs/outline.md): what it's about and its plan,
  // in its own words, foregrounded and whole (scrolling on its own when long); its name, if it has
  // one, is the header's. b, or a double-click, edits them in place with the
  // full editor, back where you were in them (notesplace.ts). ⤢ (or :notes) opens them in a window of
  // their own. Empty, nothing shows (b starts it).
  import { cancelEdit, editBody, keepEditing, saveNotes } from "./edit";
  import { copyPlain } from "./copy";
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
    return renderMarkdown(withRefs(store.model, view.body, view.current?.id, view.hidden));
  });
  const editing = $derived(hasKeys(pane) && ui.editing?.kind === "body" && ui.editing.id === view.current?.id);
</script>

{#if view.current && !view.over && (editing || view.body)}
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
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (delegated click follows ref chips and dblclick enters edit mode; keyboard uses b at the vim root) -->
      <!-- design-ignore: web/no-clickable-div -- delegated click handler follows markdown links inside rendered prose -->
      <div
        class="prose-entry scroll-quiet max-h-[40vh] overflow-y-auto text-foreground"
        use:tally={["edit.notes", "dblclick"]}
        ondblclick={editBody}
        onclick={followRef}
      >
        <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by DOMPurify in md.ts -->
        {@html html}
      </div>
      <Tooltip
        label={copyPlain("sidebar.thread_notes.popout_title")}
        side="bottom"
        align="end"
        class="absolute top-1 right-1.5 hidden group-hover:inline-flex"
      >
        <button
          type="button"
          class="rounded-sm bg-background/90 p-0.5 text-muted-foreground backdrop-blur-xs hover:bg-muted hover:text-foreground"
          aria-label={copyPlain("sidebar.thread_notes.popout_title")}
          onclick={() => view.current && sidebar.openWriting(view.current.id)}
        >
          <Icon name="maximize" class="size-3" />
        </button>
      </Tooltip>
    {/if}
  </section>
{/if}
