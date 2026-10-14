<script lang="ts">
  // The : command line, in place of the mode line: one line of vim, like every other place you
  // type. It opens in insert mode at the end, empty or on a line to edit (c, >, X and P start one,
  // for the entry they were pressed on). ↵ runs the line (commands.ts) from either mode; Esc goes
  // to normal mode, and Esc again (or ⌫ on an empty line) closes it. While :break's app is typed,
  // the names earlier breaks used are offered beside it, newest first; while :with's row is, the
  // day's rows, the closest first; ⇥ takes the first. (The / filter: FilterBar.svelte.)
  import { onDestroy, onMount } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import { appsFor } from "$shared/breakline";
  import { rowsFor } from "$shared/withline";
  import { appNames } from "./breakkeys";
  import { rowNames } from "./withkeys";
  import { runCommand } from "./commands";
  import { store } from "./store.svelte";
  import Keys from "./Keys.svelte";
  import { createEditor, setDoc } from "./editor";
  import { closeOverlay, focusRoot, ui } from "./ui.svelte";
  import { used } from "./usage";

  const opened = ui.overlay;
  const command = opened?.kind === "command" ? opened : undefined;
  const start = command?.text ?? "";
  /** The command c, >, X or P opened the line on (they count as its use already). */
  const keyed = command?.text?.trim().split(/\s+/)[0];
  let el: HTMLDivElement;
  let view: EditorView | undefined;

  /** Names offered as they're typed: after :break, the apps earlier breaks called; after :with,
   *  the day's rows. */
  const breaks = command ? appNames(store.model) : [];
  const rows = command ? rowNames() : [];
  const isWith = (text: string): boolean => /^\s*:?(today\s.*\s)?with\s/i.test(text);
  const offersFor = (text: string) => (!command ? [] : isWith(text) ? rowsFor(text, rows) : appsFor(text, breaks));
  let apps = $state<{ name: string; line: string }[]>(offersFor(start));

  function completeApp(): boolean {
    const first = apps[0];
    if (!view || !first) return false;
    used(isWith(view.state.doc.toString()) ? "plan.with" : "plan.break", "⇥");
    setDoc(view, first.line);
    return true;
  }

  function run(): boolean {
    const line = view?.state.doc.toString() ?? "";
    ui.overlay = null;
    focusRoot();
    void runCommand(line, { entry: command?.entry, thread: command?.thread, keyed });
    return true;
  }

  /** Closed without running: counted by the line it was (":", or the command a key opened). */
  function cancel(): void {
    used("line.cancel", keyed ? `:${keyed}` : ":");
    closeOverlay();
  }

  const closeIfEmpty = (): boolean => {
    if (view?.state.doc.length) return false;
    cancel();
    return true;
  };

  onMount(() => {
    const v = createEditor(el, {
      doc: start,
      insert: "end",
      oneLine: true,
      hooks: {
        submit: run,
        leave: cancel,
        discard: cancel,
        change: (text) => (apps = offersFor(text)),
        keys: [
          { key: "Backspace", run: closeIfEmpty },
          { key: "Tab", run: completeApp },
        ],
      },
    });
    view = v;
    // ↵ runs the line from either mode: caught before vim.
    v.dom.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Enter" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
        run();
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true },
    );
    v.focus();
  });
  onDestroy(() => view?.destroy());
</script>

<span class="text-foreground">:</span>
<div bind:this={el} data-command-line class="min-w-0 flex-1"></div>
{#if apps.length}
  <span class="flex min-w-0 shrink items-center gap-1 truncate text-muted-foreground"
    >{apps
      .slice(0, 3)
      .map((a) => a.name)
      .join(", ")}<Keys keys="⇥" class="h-3.5" /></span
  >
{/if}
