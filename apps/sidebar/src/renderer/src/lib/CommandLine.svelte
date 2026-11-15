<script lang="ts">
  // The : command line, in place of the mode line: one line of vim, like every other place you
  // type. It opens in insert mode at the end, empty or on a line to edit (c, >, X and P start one,
  // for the entry they were pressed on). ↵ runs the line (commands.ts) from either mode; Esc goes
  // to normal mode, and Esc again (or ⌫ on an empty line) closes it. (The / filter: FilterBar.svelte.)
  import { onDestroy, onMount } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import { runCommand } from "./commands";
  import { createEditor } from "./editor";
  import { closeOverlay, focusRoot, ui } from "./ui.svelte";
  import { used } from "./usage";

  const opened = ui.overlay;
  const command = opened?.kind === "command" ? opened : undefined;
  const start = command?.text ?? "";
  /** The command c, >, X or P opened the line on (they count as its use already). */
  const keyed = command?.text?.trim().split(/\s+/)[0];
  let el: HTMLDivElement;
  let view: EditorView | undefined;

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
        keys: [{ key: "Backspace", run: closeIfEmpty }],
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
