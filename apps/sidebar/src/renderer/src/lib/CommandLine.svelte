<script lang="ts">
  // The : command line, or the / (or g/) line that filters the thread on screen or Today, in place
  // of the mode line: one line of vim, like every other place you type. It opens in insert mode at
  // the end, empty or on a line to edit (c, >, X and P start one, for the entry they were pressed
  // on; / and g/ start on the place's filter, and ↵ makes it look where the line says). ↵ runs
  // the line (commands.ts, filters.svelte.ts) from either mode; Esc goes to normal mode, and Esc
  // again (or ⌫ on an empty line) closes it. The / line walks through past filters as vim's /
  // line does: ↑ ↓ or ⌃p ⌃n, and k j in normal mode. While :break's app is typed, the names
  // earlier breaks used are offered beside it, newest first; while :with's row is, the day's rows,
  // the closest first; while :today's name is, what's been planned lately and the threads, the
  // closest first; ⇥ takes the first.
  import { onDestroy, onMount } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import { appsFor } from "$shared/breakline";
  import { plannableFor } from "$shared/todayoffers";
  import { rowsFor } from "$shared/withline";
  import { appNames } from "./breakkeys";
  import { plannable } from "./plannable";
  import { keyDay, rowNames } from "./withkeys";
  import { runCommand } from "./commands";
  import { store } from "./store.svelte";
  import Keys from "./Keys.svelte";
  import { createEditor, setDoc, vimIdle } from "./editor";
  import { HistoryWalk } from "./filter";
  import { applyFilter, filters, keptAt } from "./filters.svelte";
  import { listStep } from "./keys";
  import { closeOverlay, focusRoot, ui } from "./ui.svelte";
  import { used } from "./usage";

  const opened = ui.overlay;
  const command = opened?.kind === "command" ? opened : undefined;
  const filtering = opened?.kind === "filter" ? opened : undefined;
  const start = filtering ? (keptAt(filtering.place)?.line ?? "") : (command?.text ?? "");
  /** The command c, >, X or P opened the line on (they count as its use already). */
  const keyed = command?.text?.trim().split(/\s+/)[0];
  let el: HTMLDivElement;
  let view: EditorView | undefined;

  /** Names offered as they're typed: after :break, the apps earlier breaks called; after :with,
   *  the day's rows; after :today, what can be planned by name. */
  const breaks = command ? appNames(store.model) : [];
  const rows = command ? rowNames() : [];
  const plans = command ? plannable(keyDay()) : [];
  const isWith = (text: string): boolean => /^\s*:?(today\s.*\s)?with\s/i.test(text);
  const isToday = (text: string): boolean => /^\s*:?today\s/i.test(text);
  const offersFor = (text: string) =>
    !command
      ? []
      : isWith(text)
        ? rowsFor(text, rows)
        : isToday(text)
          ? plannableFor(text, plans)
          : appsFor(text, breaks);
  let apps = $state<{ name: string; line: string }[]>(offersFor(start));

  function completeApp(): boolean {
    const first = apps[0];
    if (!view || !first) return false;
    const doc = view.state.doc.toString();
    used(isWith(doc) ? "plan.with" : isToday(doc) ? "plan.today" : "plan.break", "⇥");
    setDoc(view, first.line);
    return true;
  }

  function run(): boolean {
    const line = view?.state.doc.toString() ?? "";
    ui.overlay = null;
    focusRoot();
    if (filtering) applyFilter(filtering.place, filtering.deep, line);
    else void runCommand(line, { entry: command?.entry, thread: command?.thread, keyed });
    return true;
  }

  /** Closed without running: counted by the line it was ("/", ":", or the command a key opened). */
  function cancel(): void {
    used("line.cancel", filtering ? "/" : keyed ? `:${keyed}` : ":");
    closeOverlay();
  }

  const closeIfEmpty = (): boolean => {
    if (view?.state.doc.length) return false;
    cancel();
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
    used("filter.history", dir > 0 ? "↓" : "↑");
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
    if (!filtering || e.metaKey || e.altKey) return 0;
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
        leave: cancel,
        discard: cancel,
        cursor: forget,
        change: (text) => (apps = offersFor(text)),
        keys: [
          { key: "Backspace", run: closeIfEmpty },
          { key: "Tab", run: completeApp },
        ],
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

<span class="text-foreground">{filtering ? (filtering.deep ? "/" : "g/") : ":"}</span>
<div bind:this={el} data-command-line class="min-w-0 flex-1"></div>
{#if apps.length}
  <span class="flex min-w-0 shrink items-center gap-1 truncate text-muted-foreground"
    >{apps
      .slice(0, 3)
      .map((a) => a.name)
      .join(", ")}<Keys keys="⇥" class="h-3.5" /></span
  >
{/if}
