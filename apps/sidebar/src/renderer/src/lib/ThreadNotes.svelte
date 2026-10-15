<script lang="ts">
  // A thread's notes, at its top (docs/outline.md): the thread's plan, in its own words, foregrounded
  // and whole (scrolling on its own when long). b, or a double-click, edits them in place with the
  // full editor; ⤢ (or :notes) opens them in a window of their own. Empty, a quiet line says how to
  // start. Then a quiet line: below it, what's filed in the thread, captured.
  import { cancelEdit, editBody, keepEditing, saveEdit } from "./edit";
  import type { VimMode } from "./editor";
  import { renderMarkdown } from "./md";
  import { tally } from "./tally";
  import { ui } from "./ui.svelte";
  import { view } from "./view.svelte";
  import Editor from "./Editor.svelte";
  import Keys from "./Keys.svelte";
  import Maximize2 from "@lucide/svelte/icons/maximize-2";

  const save = (text: string): void => void saveEdit(text);
  const setMode = (m: VimMode): void => {
    ui.vimMode = m;
  };
  const editing = $derived(ui.editing?.kind === "body" && ui.editing.id === view.current?.id);
</script>

{#if view.current && !view.over}
  <section class="group relative shrink-0 border-t border-border px-2 pt-1 pb-1">
    {#if editing}
      <Editor
        bind:this={ui.editor}
        doc={view.head?.text ?? ""}
        insert="end"
        onsave={save}
        oncancel={cancelEdit}
        ondraft={keepEditing}
        onmode={setMode}
      />
    {:else if view.body}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="prose-entry scroll-quiet max-h-[40vh] overflow-y-auto text-xs/relaxed text-foreground/90"
        use:tally={["edit.notes", "dblclick"]}
        ondblclick={editBody}
      >
        <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by DOMPurify in md.ts -->
        {@html renderMarkdown(view.body)}
      </div>
      <button
        class="absolute top-1 right-1.5 hidden rounded-sm p-0.5 text-muted-foreground group-hover:block hover:bg-muted hover:text-foreground"
        title="The notes in a window of their own (:notes)"
        onclick={() => view.current && window.sidebar.openWriting(view.current.id)}><Maximize2 class="size-3" /></button
      >
    {:else}
      <div class="flex items-center gap-1 text-[0.625rem] text-muted-foreground/70">
        <Keys keys="b" class="h-3.5" />the thread's plan, in your words
      </div>
    {/if}
  </section>
{/if}
