<script lang="ts">
  // :outline, as first tried (docs/outline.md): the thread on screen as one buffer (outlinedoc.ts),
  // read-only, moved through with vim. Esc, or :outline again, goes back to the thread as it was.
  import { onDestroy, onMount } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import { createEditor } from "./editor";
  import { outlineDoc } from "./outlinedoc";
  import { store } from "./store.svelte";
  import { focusRoot, ui } from "./ui.svelte";
  import { view } from "./view.svelte";

  let el: HTMLDivElement;
  let editor: EditorView | undefined;

  function close(): void {
    ui.outlineView = false;
    focusRoot();
  }

  onMount(() => {
    const t = view.current;
    if (!t) return;
    editor = createEditor(el, {
      doc: outlineDoc(store.model, t),
      readOnly: true,
      cursor: "start",
      hooks: { leave: close, discard: close },
    });
    editor.focus();
  });
  onDestroy(() => editor?.destroy());
</script>

<div class="scroll-quiet min-h-0 flex-1 overflow-y-auto border-t border-border px-2 py-1" data-outline>
  <div bind:this={el}></div>
</div>
