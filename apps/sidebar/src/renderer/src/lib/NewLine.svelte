<script lang="ts">
  // A new line at Today, among the month's, the week's or the Plan's rows where o, O or p opened it
  // (linekeys.ts, newline.ts): one line of vim, like every other place you type, opened in insert
  // mode. ↵ in insert mode puts it there, free text as written (spanlines.ts), and opens the next
  // under it, as ↵ in vim starts a new line; ↵ on an empty line gives the keyboard back. In normal
  // mode ↵ is nothing. Esc goes to normal mode, and Esc again puts what's written
  // there and gives the keyboard back; :q! drops it; ⌫ on an empty line closes it.
  import { onDestroy, onMount } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import type { Id } from "$shared/model";
  import type { Span } from "$shared/spans";
  import { createEditor, setDoc } from "./editor";
  import { addLine } from "./spanlines";
  import { focusRoot, ui } from "./ui.svelte";
  import { used } from "./usage";

  const { span }: { span: Span } = $props();
  let el: HTMLDivElement;
  let view: EditorView | undefined;
  let closed = false;
  /** Drawn afresh elsewhere, or closed: a blur then is nothing. */
  let gone = false;
  const USE = { day: "plan.add", week: "week.aim", month: "month.aim" } as const;

  /** What o, O or p opened it for (a line under the next row is another). */
  let mine = ui.adding;
  /** As written, lines and all (⇧↵, or o in normal mode, makes another): only the ends trimmed. */
  const words = (): string => (view?.state.doc.toString() ?? "").replace(/[ \t]+$/gm, "").trim();

  /** Clicked away from, with nothing written: closed. */
  function blurred(): void {
    setTimeout(() => {
      if (!gone && ui.adding === mine && view && !view.hasFocus && !view.state.doc.length) close();
    });
  }

  function close(): void {
    if (closed) return;
    closed = true;
    ui.adding = null;
    ui.vimMode = "normal";
    focusRoot();
  }

  /** Puts the line there; `next`: and opens one under it, the line empty again for it. */
  async function put(next: boolean): Promise<void> {
    const line = words();
    const place = ui.adding;
    if (closed || !view || !place) return;
    if (!line) return close();
    used(USE[span]);
    if (next) setDoc(view, "");
    else close();
    const at = await addLine(line, place);
    // (Unless it was closed or opened elsewhere meanwhile. This line may be gone, drawn afresh
    // where the new row moved it.)
    if (next && ui.adding === place) under(at);
  }

  /** The next line, under the row just put there: drawn there afresh if that's another place. */
  function under(at: Id | undefined): void {
    if (!at) return close();
    ui.adding = { span, at };
    mine = ui.adding;
  }

  const closeIfEmpty = (): boolean => {
    if (view?.state.doc.length) return false;
    close();
    return true;
  };

  onMount(() => {
    const v = createEditor(el, {
      insert: "end",
      hooks: {
        submit: () => void put(true),
        leave: () => void put(false),
        discard: close,
        mode: (m) => (ui.vimMode = m),
        focus: (f) => {
          if (!f) blurred();
        },
        keys: [{ key: "Backspace", run: closeIfEmpty }],
      },
    });
    view = v;
    // ↵: caught before vim, which would make it two lines.
    v.dom.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Enter" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
        if (ui.vimMode === "insert") void put(true);
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true },
    );
    ui.vimMode = "insert";
    v.focus();
  });
  onDestroy(() => {
    gone = true;
    view?.destroy();
  });
</script>

<div bind:this={el} class="min-w-0 px-1.5 py-0.5 text-[0.75rem]"></div>
