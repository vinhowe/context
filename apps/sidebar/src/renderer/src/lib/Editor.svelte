<script lang="ts">
  // In-place CodeMirror/vim editor for one entry's text. It saves and closes on ⌘↵, :w, or Esc
  // from normal mode; :q! discards. j/k past the first/last line save and hand off to the
  // neighboring entry, so a thread edits like one buffer.
  import { onDestroy, onMount } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import { createEditor, type VimMode } from "./editor";

  const {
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
  }: {
    doc: string;
    placeholder?: string;
    insert?: "start" | "end" | false;
    cursor?: "start" | "end";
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
  } = $props();

  let el: HTMLDivElement;
  let view: EditorView | undefined;
  let done = false;

  function finish(save: boolean): void {
    if (done || !view) return;
    done = true;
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
        mode: (m) => onmode?.(m),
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
    onmode?.(insert ? "insert" : "normal");
    view.focus();
  });
  onDestroy(() => view?.destroy());
</script>

<div bind:this={el}></div>
