<script lang="ts">
  // In-place CodeMirror/vim editor for one entry's text. It saves and closes on ⌘↵, :w, or Esc
  // from normal mode; :q! discards. j/k past the first/last line save and hand off to the
  // neighboring entry, so a thread edits like one buffer. # files it into a thread there and then
  // (mention.svelte.ts), as in the entry box; [[ refers to an entry, found by what it says
  // (linkpick.svelte.ts), drawn as a chip, and gd on a chip goes to it (refwidget.ts). ↵ (with
  // `onnext`) keeps it and starts a new row after it (newrow.ts); ⇧↵ is a new line. On an empty
  // new row (`choosing`), a single Esc exits straight to outline normal mode. Tab / ⇧Tab (with
  // `onshift`) take its row a level in or out (nesting.ts).
  import { onDestroy, onMount } from "svelte";
  import { insertNewlineAndIndent } from "@codemirror/commands";
  import type { EditorView } from "@codemirror/view";
  import { insertNewlineContinueMarkup } from "@context/editor";
  import type { Id } from "$shared/model";
  import { createEditor, type VimMode } from "./editor";
  import { mention, mentionKey, watchMention } from "./mention.svelte";
  import MentionPicker from "./MentionPicker.svelte";
  import { linkKey, watchLink } from "./linkpick.svelte";
  import LinkPicker from "./LinkPicker.svelte";
  import { goToEntry } from "./goto";
  import { used } from "./usage";

  const {
    entry,
    doc,
    insert = "end",
    cursor,
    onsave,
    oncancel,
    onpin,
    onmode,
    onboundary,
    hasneighbor,
    ondraft,
    onplace,
    onnext,
    onshift,
    choosing = false,
  }: {
    /** The entry edited (for # to file it). */
    entry?: Id;
    doc: string;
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
    /** Where the cursor was as it closed (to open there again: notesplace.ts). */
    onplace?: (at: number) => void;
    /** ⇧↵: closed with the text as it is, for a new row to start after it. */
    onnext?: (text: string) => void;
    /** Tab / ⇧Tab: closed with the text as it is, for its row to go a level in or out. */
    onshift?: (text: string, dir: 1 | -1) => void;
    /** A row being written: # picks its choices, kept with it (rowchoices.ts). */
    choosing?: boolean;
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

  /** Tab / ⇧Tab: done here, and the row a level in or out (nesting.ts). */
  function shift(dir: 1 | -1): boolean {
    if (!done && view && onshift) {
      done = true;
      used("row.indent");
      onshift(view.state.doc.toString(), dir);
    }
    return true;
  }

  /** ⇧↵ (when ↵ starts the next row): insert a new line inside the entry (continuing lists). */
  function newline(): boolean {
    if (!view) return false;
    return insertNewlineContinueMarkup(view) || insertNewlineAndIndent(view);
  }

  /** The keys this editor takes ahead of vim: ↵ (next row), ⇧↵ (new line), Tab and ⇧Tab. */
  function rowKeys(): { key: string; run: () => boolean }[] {
    return [
      ...(onnext
        ? [
            { key: "Enter", run: next },
            { key: "Shift-Enter", run: newline },
          ]
        : []),
      ...(onshift
        ? [
            { key: "Tab", run: () => shift(1) },
            { key: "Shift-Tab", run: () => shift(-1) },
          ]
        : []),
    ];
  }

  /** ↵: done here, and on to a new row. */
  function next(): boolean {
    if (!done && view && onnext) {
      done = true;
      used("write.next");
      onnext(view.state.doc.toString());
    }
    return true;
  }

  const plainEscape = (e: KeyboardEvent): boolean =>
    e.key === "Escape" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;

  /** Single Esc on an empty new row: exit straight to outline normal mode (nothing to Vim-edit). */
  function leaveEmpty(e: KeyboardEvent): boolean {
    if (!choosing || !plainEscape(e) || !view || view.state.doc.length > 0) return false;
    if (e.target instanceof Element && e.target.closest(".cm-vim-panel")) return false;
    used("write.leave-empty", "Esc");
    finish(true);
    return true;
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
      insert,
      cursor,
      hooks: {
        keys: rowKeys(),
        submit: () => finish(true),
        leave: () => finish(true),
        discard: () => finish(false),
        pin: (term) => {
          if (!done && view && onpin?.(term, view.state.doc.toString())) done = true;
        },
        mode: (m) => onmode?.(m),
        ref: (id) => {
          finish(true);
          void goToEntry(id);
        },
        cursor: (v) => {
          if (entry) watchMention(v, entry);
          else if (choosing) watchMention(v, null);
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
    // The # and [[ pickers' keys, and single-Esc on an empty new row, ahead of vim.
    el.addEventListener(
      "keydown",
      (e) => {
        if (view && linkKey(e, view)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if ((mention.target?.editor === view && mentionKey(e)) || leaveEmpty(e)) {
          e.preventDefault();
          e.stopPropagation();
        }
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
