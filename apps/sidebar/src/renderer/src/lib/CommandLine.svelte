<script lang="ts">
  // The : command line, or the / line that filters the thread on screen, in place of the mode
  // line: one line of vim, like every other place you type. It opens in insert mode at the end,
  // empty or on a line to edit (c, >, X and P start one, for the entry they were pressed on; /
  // starts on the thread's filter). ↵ runs the line (commands.ts, filters.svelte.ts) from either
  // mode; Esc goes to normal mode, and Esc again (or ⌫ on an empty line) closes it. The / line
  // walks through past filters as vim's / line does: ↑ ↓ or ⌃p ⌃n, and k j in normal mode.
  import { onDestroy, onMount } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import { runCommand } from "./commands";
  import { createEditor, setDoc, vimIdle } from "./editor";
  import { HistoryWalk } from "./filter";
  import { applyFilter, filterLine, filters } from "./filters.svelte";
  import { listStep } from "./keys";
  import { closeOverlay, focusRoot, ui } from "./ui.svelte";

  const opened = ui.overlay;
  const command = opened?.kind === "command" ? opened : undefined;
  const thread = opened?.kind === "filter" ? opened.thread : undefined;
  const start = thread ? filterLine(thread) : (command?.text ?? "");
  let el: HTMLDivElement;
  let view: EditorView | undefined;

  function run(): boolean {
    const line = view?.state.doc.toString() ?? "";
    ui.overlay = null;
    focusRoot();
    if (thread) applyFilter(thread, line);
    else void runCommand(line, { entry: command?.entry, thread: command?.thread });
    return true;
  }

  const closeIfEmpty = (): boolean => {
    if (view?.state.doc.length) return false;
    closeOverlay();
    return true;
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
    walked = line;
    setDoc(view, line);
  }

  const forget = (v: EditorView): void => {
    if (v.state.doc.toString() !== walked) walk = undefined;
  };

  const plain = (e: KeyboardEvent): boolean => !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
  const NORMAL_WALK: Partial<Record<string, 1 | -1>> = { j: 1, k: -1 };

  /** Which way a key walks the / line's history (0: it doesn't). */
  function walkDir(e: KeyboardEvent, v: EditorView): 1 | -1 | 0 {
    if (!thread || e.metaKey || e.altKey) return 0;
    const normal = plain(e) && vimIdle(v) ? NORMAL_WALK[e.key] : undefined;
    return normal ?? listStep(e);
  }

  onMount(() => {
    const v = createEditor(el, {
      doc: start,
      insert: "end",
      oneLine: true,
      hooks: {
        submit: run,
        leave: closeOverlay,
        discard: closeOverlay,
        cursor: forget,
        keys: [{ key: "Backspace", run: closeIfEmpty }],
      },
    });
    view = v;
    // ↵ runs the line from either mode, and the walk keys walk: caught before vim, which takes
    // them in normal mode.
    v.dom.addEventListener(
      "keydown",
      (e) => {
        const dir = walkDir(e, v);
        if (e.key === "Enter" && plain(e)) run();
        else if (dir) step(dir);
        else return;
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true },
    );
    v.focus();
  });
  onDestroy(() => view?.destroy());
</script>

<span class="text-foreground">{thread ? "/" : ":"}</span>
<div bind:this={el} data-command-line class="min-w-0 flex-1"></div>
