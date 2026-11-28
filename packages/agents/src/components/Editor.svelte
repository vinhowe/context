<script lang="ts">
  import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
  import { EditorState } from "@codemirror/state";
  import { drawSelection, EditorView, keymap, placeholder as placeholderText } from "@codemirror/view";
  import { getCM, Vim, vim } from "@replit/codemirror-vim";
  import { onMount } from "svelte";

  import { cn } from "../lib/utils";
  import { editorKeyAction } from "../keys/editorKeys";
  import { nav, type EditorControls } from "../keys/nav.svelte";
  import { draftAt, plain, type Text as Shown } from "../lib/copy";
  import "../lib/vimHooks";

  /**
   * A CodeMirror editor with real vim. It owns every key typed in it; the app sees only the ones
   * it hands back: Escape in idle normal mode (leave) and Cmd+Enter / Ctrl+Enter (submit).
   */
  const {
    initial = "",
    placeholder = "",
    singleLine = false,
    composer = false,
    onChange,
    onSubmit,
    onAlternateSubmit,
    onready,
  }: {
    initial?: string;
    placeholder?: Shown;
    singleLine?: boolean;
    /** Registers as the editor `i` goes to. */
    composer?: boolean;
    onChange?: (text: string) => void;
    /** Resolves true once the text is used, which removes it from the editor. */
    onSubmit: (text: string) => boolean | Promise<boolean>;
    /** Optional alternate submit action (Cmd+Shift+Enter / Ctrl+Shift+Enter). */
    onAlternateSubmit?: ((text: string) => boolean | Promise<boolean>) | undefined;
    onready?: (controls: EditorControls) => void;
  } = $props();

  let host: HTMLDivElement;
  let view: EditorView | undefined;
  let focused = false;
  let mode = "normal";

  function vimState() {
    return view ? getCM(view)?.state.vim : undefined;
  }

  /** Normal mode with nothing typed toward a command: the only state Escape may leave from. */
  function idleNormal(): boolean {
    const state = vimState();
    if (!state || state.insertMode || state.visualMode) return false;
    const input = state.inputState;
    return (
      input.keyBuffer.length === 0 &&
      !input.operator &&
      input.prefixRepeat.length === 0 &&
      input.motionRepeat.length === 0 &&
      !state.expectLiteralNext
    );
  }

  /** The editor now: it can be destroyed while a submit is awaited. */
  const live = (): EditorView | undefined => view;

  async function submit(alternate = false) {
    const before = live();
    if (!before) return;
    const text = before.state.doc.toString();
    const handler = alternate && onAlternateSubmit ? onAlternateSubmit : onSubmit;
    if (!(await handler(text))) return;
    const after = live();
    // Remove only what was submitted: anything typed while it was sending stays.
    if (after?.state.doc.toString().startsWith(text)) {
      after.dispatch({ changes: { from: 0, to: text.length, insert: "" } });
    }
  }

  function enter() {
    if (!view) return;
    view.focus();
    const cm = getCM(view);
    if (!cm) return;
    // A mouse selection leaves vim in visual mode, and a half-typed command leaves it pending;
    // from either, `i` would start a text object instead of inserting.
    for (let tries = 0; tries < 3 && !cm.state.vim?.insertMode && !idleNormal(); tries++) {
      Vim.handleKey(cm, "<Esc>", "user");
    }
    if (!cm.state.vim?.insertMode) Vim.handleKey(cm, "i", "user");
  }

  function setFocused(now: boolean) {
    if (now === focused) return;
    focused = now;
    nav.editorMode = focused ? mode : null;
    if (focused) {
      nav.help = false;
      nav.closePicker();
    }
  }

  const insertMode = () => vimState()?.insertMode === true;

  // Capture runs before CodeMirror's own handlers on the content element.
  function onKeydown(event: KeyboardEvent) {
    // Not vim's `:` and `/` prompts, and not a key that belongs to an input method.
    if (event.target !== view?.contentDOM) return;
    const action = editorKeyAction(
      {
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        repeat: event.repeat,
        isComposing: event.isComposing,
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari marks that Enter only with keyCode 229
        keyCode: event.keyCode,
      },
      {
        singleLine,
        insertMode: insertMode(),
        idleNormal: idleNormal(),
        hasAlternate: onAlternateSubmit !== undefined,
        editorComposing: view.composing,
      },
    );
    if (action === "pass") return;
    event.preventDefault();
    event.stopPropagation();
    if (action === "leave") nav.leaveEditor();
    else if (action === "newline") view.dispatch(view.state.replaceSelection("\n"), { scrollIntoView: true });
    else if (action === "submit") void submit(false);
    else if (action === "submitAlternate") void submit(true);
  }

  onMount(() => {
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initial,
        extensions: [
          vim(),
          history(),
          drawSelection(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          placeholderText(plain(placeholder)),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": plain(placeholder) }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChange?.(update.state.doc.toString());
          }),
        ],
      }),
    });
    const cm = getCM(view);
    cm?.on("vim-mode-change", (event: { mode: string; subMode?: string }) => {
      mode = event.subMode ? `${event.mode} ${event.subMode}` : event.mode;
      if (focused) nav.editorMode = mode;
    });
    // Focus anywhere in the editor counts, vim's `:` and `/` prompts included.
    const onFocusIn = () => setFocused(true);
    const onFocusOut = (event: FocusEvent) =>
      setFocused(event.relatedTarget instanceof Node && host.contains(event.relatedTarget));
    host.addEventListener("keydown", onKeydown, true);
    host.addEventListener("focusin", onFocusIn);
    host.addEventListener("focusout", onFocusOut);
    const unregister = composer ? nav.registerComposer({ enter }) : undefined;
    onready?.({ enter, submitNow: (alternate?: boolean) => void submit(alternate) });
    return () => {
      unregister?.();
      host.removeEventListener("keydown", onKeydown, true);
      host.removeEventListener("focusin", onFocusIn);
      host.removeEventListener("focusout", onFocusOut);
      if (focused) {
        nav.editorMode = null;
        nav.editorLost();
      }
      view?.destroy();
      view = undefined;
    };
  });
</script>

<div
  class={cn(
    "editor rounded-control border bg-background transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30 dark:bg-input/30",
    singleLine && "single",
    draftAt(placeholder).some(Boolean) && "draft-placeholder",
  )}
  bind:this={host}
></div>

<style>
  .editor :global(.cm-editor) {
    max-height: 40vh;
    outline: none;
  }
  .editor :global(.cm-scroller) {
    font-family: var(--font-sans);
    font-size: 0.75rem;
    line-height: 1.6;
  }
  .editor:not(.single) :global(.cm-content) {
    min-height: 3.5rem;
  }
  .editor :global(.cm-content) {
    padding: 0.4rem 0.6rem;
    caret-color: var(--color-foreground);
  }
  .editor :global(.cm-line) {
    padding: 0;
  }
  .editor :global(.cm-placeholder) {
    color: var(--color-muted-foreground);
  }
  .editor.draft-placeholder :global(.cm-placeholder) {
    font-family: var(--font-draft);
  }
  /* Insert mode's thin caret is CodeMirror's drawn cursor, black by default: use the theme. */
  .editor :global(.cm-cursor),
  .editor :global(.cm-dropCursor) {
    border-left: 1.5px solid var(--color-foreground);
    margin-left: -0.75px;
  }
  /* The block cursor only while the editor has the keyboard; elsewhere it would invite typing. */
  .editor:focus-within :global(.cm-fat-cursor) {
    background: var(--color-primary) !important;
    color: var(--color-primary-foreground) !important;
    outline: none !important;
  }
  .editor:not(:focus-within) :global(.cm-vimCursorLayer) {
    display: none;
  }
  .editor :global(.cm-selectionBackground),
  .editor :global(.cm-focused .cm-selectionBackground) {
    background: color-mix(in oklch, var(--color-primary) 18%, transparent) !important;
  }
  .editor :global(.cm-panels) {
    background: var(--color-muted);
    color: var(--color-foreground);
    border-top: 1px solid var(--color-border);
    font-family: var(--font-sans);
    font-size: 0.75rem;
  }
  .editor :global(.cm-panels input) {
    background: transparent;
    color: inherit;
    border: 0;
    outline: none;
    padding: 0.15rem 0.4rem;
  }
</style>
