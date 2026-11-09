<script lang="ts">
  // A buffer's notes under its heading at Today (buffernotes.ts): free text, as written. b in its
  // section (or a double-click) writes them in place. With none, nothing shows.
  import type { Span } from "$shared/buffers";
  import { keepBufferDraft, notesOf, saveBufferNotes, writeNotes } from "./buffernotes";
  import { cancelEdit } from "./edit";
  import type { VimMode } from "./editor";
  import { renderMarkdown } from "./md";
  import { withRefs } from "./refchips";
  import { followRef } from "./rowclick";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { ui } from "./ui.svelte";
  import { view } from "./view.svelte";
  import Editor from "./Editor.svelte";

  const { span }: { span: Span } = $props();

  const notes = $derived.by(() => {
    track(store.rev);
    return notesOf(span, view.date);
  });
  const html = $derived(notes ? renderMarkdown(withRefs(store.model, notes)) : "");
  const editing = $derived(ui.editing?.kind === "buffer" && ui.editing.span === span && ui.editing.day === view.date);
  const save = (text: string): void => void saveBufferNotes(text);
  const setMode = (m: VimMode): void => {
    ui.vimMode = m;
  };
  const edit = (): void => writeNotes(span, view.date);
</script>

{#if editing}
  <div class="px-1.5 py-0.5">
    <Editor
      bind:this={ui.editor}
      doc={notes}
      placeholder="Notes…"
      onsave={save}
      oncancel={cancelEdit}
      ondraft={keepBufferDraft}
      onmode={setMode}
    />
  </div>
{:else if notes}
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div
    class="prose-entry px-1.5 py-px text-[0.6875rem]/relaxed text-muted-foreground"
    ondblclick={edit}
    onclick={followRef}
  >
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by DOMPurify in md.ts -->
    {@html html}
  </div>
{/if}
