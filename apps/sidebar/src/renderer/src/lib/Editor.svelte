<script lang="ts">
  // In-place CodeMirror/vim editor for one entry's text. It saves and closes on ⌘↵, :w, or Esc
  // from normal mode; :q! discards. j/k past the first/last line save and hand off to the
  // neighboring entry, so a thread edits like one buffer. # files it into a thread there and then
  // (mention.svelte.ts), as in the entry box; [[ links an entry, found by what it says
  // (linkpick.svelte.ts).
  import { onDestroy, onMount } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import type { Id } from "$shared/model";
  import { createEditor, type VimMode } from "./editor";
  import { mention, mentionKey, watchMention } from "./mention.svelte";
  import MentionPicker from "./MentionPicker.svelte";
  import { linkKey, watchLink } from "./linkpick.svelte";
  import LinkPicker from "./LinkPicker.svelte";

  const {
    entry,
    doc,
    placeholder = "",
    insert = "end",
    cursor,
    onsave,
    oncancel,
    onpin,
    onmode,
    onboundary,
    hasneighbor,
    ondraft,
    online,
    onplace,
  }: {
    /** The entry edited (for # to file it). */
    entry?: Id;
    doc: string;
    placeholder?: string;
    insert?: "start" | "end" | false;
    cursor?: "start" | "end" | number;
    onsave: (text: string) => void;
    oncancel: () => void;
    /** :pin [term] while editing, with the text as it is: true if it took it (it saves the text
     *  and pins in one step, and closes the editor); false leaves the editor open. */
    onpin?: (term: string, text: string) => boolean;
    onmode?: (mode: VimMode) => void;
    onboundary?: (dir: 1 | -1) => void;
    /** Is there an entry to hand off to in that direction? (If not, j/k stay plain vim.) */
    hasneighbor?: (dir: 1 | -1) => boolean;
    /** The text as typed so far (drafts.ts keeps it). */
    ondraft?: (text: string) => void;
    /** A command about an entry, typed here: for the cursor's line (a thread's notes, promote.ts). */
    online?: (command: string, view: EditorView) => void;
    /** Where the cursor was as it closed (to open there again: notesplace.ts). */
    onplace?: (at: number) => void;
  } = $props();

  let el: HTMLDivElement;
  // (Raw state: the pickers above it show once it exists, and compare it as itself.)
  let view = $state.raw<EditorView | undefined>();
  let done = false;

  function finish(save: boolean): void {
    if (done || !view) return;
    done = true;
    onplace?.(view.state.selection.main.head);
    if (save) onsave(view.state.doc.toString());
    else oncancel();
  }

  export function focus(): void {
    view?.focus();
  }

  /** Save and close (used when leaving the sidebar mid-edit). */
  export function commit(): void {
    finish(true);
  }

  onMount(() => {
    view = createEditor(el, {
      doc,
      placeholder,
      insert,
      cursor,
      hooks: {
        submit: () => finish(true),
        leave: () => finish(true),
        discard: () => finish(false),
        pin: (term) => {
          if (!done && view && onpin?.(term, view.state.doc.toString())) done = true;
        },
        line: online
          ? (c) => {
              if (view) online(c, view);
            }
          : undefined,
        mode: (m) => onmode?.(m),
        cursor: (v) => {
          if (entry) watchMention(v, entry);
          watchLink(v);
        },
        focus: (f) => {
          if (!f && mention.target?.editor === view) mention.at = null;
        },
        change: (t) => ondraft?.(t),
        boundary: onboundary
          ? (dir) => {
              if (hasneighbor && !hasneighbor(dir)) return false;
              finish(true);
              onboundary(dir);
              return true;
            }
          : undefined,
      },
    });
    // The # and [[ pickers' keys, ahead of vim while one's open here.
    el.addEventListener(
      "keydown",
      (e) => {
        if (view && linkKey(e, view)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (mention.target?.editor !== view || !mentionKey(e)) return;
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true },
    );
    onmode?.(insert ? "insert" : "normal");
    view.focus();
  });
  onDestroy(() => view?.destroy());
</script>

<div class="relative">
  {#if view}<MentionPicker editor={view} /><LinkPicker editor={view} />{/if}
  <div bind:this={el}></div>
</div>
