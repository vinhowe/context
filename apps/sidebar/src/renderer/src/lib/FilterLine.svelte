<script lang="ts">
  // The / bar's line (FilterBar.svelte), where it's typed, opening at the end of the place's
  // filter. What's typed filters the log as it's typed (a moment after the last key). As a search
  // box does: ↵ keeps it and gives the log the keyboard; Esc clears it and closes; ⌫ on an empty
  // line too. ↑ ↓ or ⌃p ⌃n walk through past filters, as vim's / line does.
  import { onDestroy, onMount } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import { createEditor, setDoc } from "./editor";
  import { HistoryWalk } from "./filter";
  import { applyFilter, clearFilter, filters, keptAt, previewFilter } from "./filters.svelte";
  import { listStep } from "@context/ui/keys";
  import { closeOverlay, focusRoot } from "./ui.svelte";
  import { used } from "./usage";

  const { place, deep }: { place: string | null; deep: boolean } = $props();

  let start = "";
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

  /** Esc, or ⌫ on an empty line: no filter, and the bar closes. */
  function clear(): boolean {
    clearTimeout(settle);
    clearFilter(place, "Esc");
    closeOverlay();
    focusRoot();
    return true;
  }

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
  const walkDir = (e: KeyboardEvent): 1 | -1 | 0 => (e.metaKey || e.altKey ? 0 : listStep(e));

  /** What a key does here before vim sees it (false: vim's, as typed). */
  function own(e: KeyboardEvent, v: EditorView): boolean {
    const dir = walkDir(e);
    if (e.key === "Enter" && plain(e)) keep();
    else if (e.key === "Escape") clear();
    else if (e.key === "Backspace" && plain(e) && !v.state.doc.length) clear();
    else if (dir) step(dir);
    else return false;
    return true;
  }

  onMount(() => {
    start = keptAt(place)?.line ?? "";
    const v = createEditor(el, {
      doc: start,
      insert: "end",
      oneLine: true,
      hooks: { submit: keep, leave: clear, discard: clear, cursor: forget, change: typed },
    });
    view = v;
    // Caught before vim, which would take Esc to normal mode.
    v.dom.addEventListener(
      "keydown",
      (e) => {
        if (!own(e, v)) return;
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
