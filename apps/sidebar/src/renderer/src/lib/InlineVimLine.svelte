<script lang="ts">
  // Single-line in-place CodeMirror + vim editor shared for outline titles (tasks, split views,
  // inline new rows). Mirrors `Editor.svelte` ergonomics: `i`/`I` insert start, `a`/`A` insert end,
  // `e` normal mode, `Esc` insert -> normal -> save, `Enter` / `⌘Enter` / `:w` save, `:q!` discard.
  import { onDestroy, onMount } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import { afterFocusLoss } from "@context/ui";
  import { createEditor, isPlainKey, type VimMode } from "./editor";

  const {
    doc = "",
    insert = "end",
    cursor = "start",
    placeholder = "",
    emptyLeaveOnEsc = false,
    onsave,
    oncancel,
    onmode,
  }: {
    doc?: string;
    insert?: "start" | "end" | false;
    cursor?: "start" | "end" | number;
    placeholder?: string;
    /** Single Esc on an empty brand-new line exits immediately (matching `Editor.svelte`). */
    emptyLeaveOnEsc?: boolean;
    onsave: (text: string) => void;
    oncancel: () => void;
    onmode?: (mode: VimMode) => void;
  } = $props();

  let host: HTMLDivElement;
  let view: EditorView | undefined;
  let done = false;

  function finish(save: boolean): void {
    if (done || !view) return;
    done = true;
    const text = view.state.doc.toString().replace(/\r?\n/g, " ");
    if (save) onsave(text);
    else oncancel();
  }

  function leaveEmpty(e: KeyboardEvent): boolean {
    if (!emptyLeaveOnEsc || e.key !== "Escape" || !isPlainKey(e) || !view || view.state.doc.length > 0) return false;
    if (e.target instanceof Element && e.target.closest(".cm-vim-panel")) return false;
    finish(false);
    return true;
  }

  onMount(() => {
    const v = createEditor(host, {
      doc,
      insert,
      cursor,
      placeholder,
      oneLine: true,
      hooks: {
        keys: [
          {
            key: "Enter",
            run: () => {
              finish(true);
              return true;
            },
          },
        ],
        submit: () => finish(true),
        leave: () => finish(true),
        discard: () => finish(false),
        mode: (m) => onmode?.(m),
      },
    });
    view = v;
    v.dom.addEventListener(
      "keydown",
      (e) => {
        if (!leaveEmpty(e)) return;
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true },
    );
    v.dom.addEventListener("focusout", (e) => {
      afterFocusLoss(host, e, () => {
        if (!destroyed) finish(true);
      });
    });
    onmode?.(insert ? "insert" : "normal");
    v.focus();
  });

  let destroyed = false;
  onDestroy(() => {
    destroyed = true;
    view?.destroy();
  });
</script>

<div bind:this={host} class="min-w-0 flex-1 font-sans tracking-tight"></div>
