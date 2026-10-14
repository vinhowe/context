<script lang="ts">
  // The / bar's line (FilterBar.svelte), where it's typed: one line of vim, opening in insert mode
  // at the end of the place's filter. What's typed filters the log as it's typed (a moment after
  // the last key). ↵ keeps it and gives the log the keyboard; ⌫ on an empty line clears it; Esc
  // goes to normal mode, and Esc again puts back what was there when it opened. ↑ ↓ or ⌃p ⌃n (and
  // k j in normal mode) walk through past filters, as vim's / line does.
  import { onDestroy, onMount } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import { createEditor, setDoc, vimIdle } from "./editor";
  import { HistoryWalk } from "./filter";
  import { applyFilter, filters, keptAt, previewFilter, setFilter } from "./filters.svelte";
  import { listStep } from "./keys";
  import { closeOverlay, focusRoot } from "./ui.svelte";
  import { used } from "./usage";

  const { place, deep }: { place: string | null; deep: boolean } = $props();

  /** What was there when it opened (Esc Esc puts it back). */
  const before = keptAt(place);
  const start = before?.line ?? "";
  let el: HTMLDivElement;
  let view: EditorView | undefined;

  /** Typing settles for this long before the log is filtered. */
  const SETTLE_MS = 120;
  let settle: ReturnType<typeof setTimeout> | undefined;
  function typed(text: string): void {
    clearTimeout(settle);
    settle = setTimeout(() => previewFilter(place, deep, text), SETTLE_MS);
  }

  function keep(): boolean {
    clearTimeout(settle);
    applyFilter(place, deep, view?.state.doc.toString() ?? "");
    closeOverlay();
    focusRoot();
    return true;
  }

  function putBack(): void {
    clearTimeout(settle);
    used("line.cancel", "/");
    setFilter(place, before?.line ?? "", before?.deep ?? deep, false);
    closeOverlay();
    focusRoot();
  }

  const clearIfEmpty = (): boolean => {
    if (view?.state.doc.length) return false;
    return keep();
  };

  // A walk through past filters starts from the line as typed (as it opened, nothing typed yet);
  // typing again starts a new one.
  let walk: HistoryWalk | undefined;
  let walked: string | undefined;

  function step(dir: 1 | -1): void {
    if (!view) return;
    const doc = view.state.doc.toString();
    walk ??= new HistoryWalk($state.snapshot(filters.past), doc === start ? "" : doc, doc);
    const line = dir > 0 ? walk.newer() : walk.older();
    if (line === undefined) return;
    used("filter.history", dir > 0 ? "↓" : "↑");
    walked = line;
    setDoc(view, line);
  }

  const forget = (v: EditorView): void => {
    if (v.state.doc.toString() !== walked) walk = undefined;
  };

  const plain = (e: KeyboardEvent): boolean => !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
  const NORMAL_WALK: Partial<Record<string, 1 | -1>> = { j: 1, k: -1 };

  function walkDir(e: KeyboardEvent, v: EditorView): 1 | -1 | 0 {
    if (e.metaKey || e.altKey) return 0;
    const normal = plain(e) && vimIdle(v) ? NORMAL_WALK[e.key] : undefined;
    return normal ?? listStep(e);
  }

  onMount(() => {
    const v = createEditor(el, {
      doc: start,
      insert: "end",
      oneLine: true,
      hooks: {
        submit: keep,
        leave: putBack,
        discard: putBack,
        cursor: forget,
        change: typed,
        keys: [{ key: "Backspace", run: clearIfEmpty }],
      },
    });
    view = v;
    // ↵ keeps it from either mode, and the walk keys walk: caught before vim, which takes them in
    // normal mode.
    v.dom.addEventListener(
      "keydown",
      (e) => {
        const dir = walkDir(e, v);
        if (e.key === "Enter" && plain(e)) keep();
        else if (dir) step(dir);
        else return;
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true },
    );
    v.focus();
  });
  onDestroy(() => {
    clearTimeout(settle);
    view?.destroy();
  });
</script>

<div bind:this={el} data-filter-line class="min-w-0 flex-1"></div>
