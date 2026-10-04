<script lang="ts">
  // The : command line, in place of the mode line: one line of vim, like every other place you
  // type. It opens in insert mode at the end, empty or on a line to edit (c and > start one, for
  // the entry they were pressed on). ↵ runs the line (commands.ts) from either mode; Esc goes to
  // normal mode, and Esc again (or ⌫ on an empty line) closes it.
  import { onDestroy, onMount } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import { runCommand } from "./commands";
  import { createEditor } from "./editor";
  import { closeOverlay, focusRoot, ui } from "./ui.svelte";

  const opened = ui.overlay?.kind === "command" ? ui.overlay : undefined;
  let el: HTMLDivElement;
  let view: EditorView | undefined;

  function run(): boolean {
    const line = view?.state.doc.toString() ?? "";
    ui.overlay = null;
    focusRoot();
    void runCommand(line, opened?.entry);
    return true;
  }

  const closeIfEmpty = (): boolean => {
    if (view?.state.doc.length) return false;
    closeOverlay();
    return true;
  };

  onMount(() => {
    view = createEditor(el, {
      doc: opened?.text ?? "",
      insert: "end",
      oneLine: true,
      hooks: {
        submit: run,
        leave: closeOverlay,
        discard: closeOverlay,
        keys: [{ key: "Backspace", run: closeIfEmpty }],
      },
    });
    // ↵ runs the line from either mode. Caught before vim, which takes it in normal mode.
    view.dom.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Enter" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        e.stopPropagation();
        run();
      },
      { capture: true },
    );
    view.focus();
  });
  onDestroy(() => view?.destroy());
</script>

<span class="text-foreground">:</span>
<div bind:this={el} data-command-line class="min-w-0 flex-1"></div>
