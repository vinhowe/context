<script lang="ts">
  import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
  import { EditorState, type Extension } from "@codemirror/state";
  import { drawSelection, EditorView, keymap, placeholder as placeholderText } from "@codemirror/view";
  import {
    createLinkPasteHandler,
    createMarkdownExtensions,
    createVimExtension,
    indentItem,
    insertNewlineContinueMarkup,
    outdentItem,
  } from "@context/editor";
  import { getCM, Vim } from "@replit/codemirror-vim";
  import { onMount } from "svelte";

  import { editorKeyAction, type EditorKeyAction } from "../keys/editorKeys";
  import { nav, type EditorControls, type EditorHandle } from "../keys/nav.svelte";
  import { draftAt, plain, type Text as Shown } from "../lib/copy";
  import { clipboardFiles, clipboardImageFile } from "../lib/editorHelpers";
  import { getLinkMeta } from "../lib/linkMeta";
  import { afterFocusLoss, cn } from "@context/ui";
  import "../lib/vimHooks";

  /**
   * A CodeMirror editor with real vim and optional markdown live preview + KaTeX + link previews.
   * It owns every key typed in it; the app sees only the ones it hands back: Escape in idle normal
   * mode (leave) and Cmd+Enter / Ctrl+Enter (submit).
   */
  const {
    initial = "",
    placeholder = "",
    singleLine = false,
    markdown: markdownProp,
    composer = false,
    paneActive = true,
    onChange,
    onSubmit,
    onAlternateSubmit,
    onPasteImage,
    onPasteFiles,
    onLeave,
    resolveImageUrl,
    extraExtensions,
    onViewReady,
    onready,
  }: {
    initial?: string;
    placeholder?: Shown;
    singleLine?: boolean;
    /** Enable markdown live preview, KaTeX math, list indent, and link previews (defaults to `!singleLine`). */
    markdown?: boolean | undefined;
    /** Registers as the editor `i` goes to. */
    composer?: boolean;
    /** Whether this editor's pane currently owns the keyboard (gates composer registration). */
    paneActive?: boolean | undefined;
    onChange?: (text: string) => void;
    /** Resolves true once the text is used, which removes it from the editor. */
    onSubmit: (text: string) => boolean | Promise<boolean>;
    /** Optional alternate submit action (Cmd+Shift+Enter / Ctrl+Shift+Enter). */
    onAlternateSubmit?: ((text: string) => boolean | Promise<boolean>) | undefined;
    /** Intercept pasted or dropped image files before default handling. */
    onPasteImage?: ((file: File) => void | Promise<void>) | undefined;
    /** Intercept all pasted or dropped files (images and attachments) before default handling. */
    onPasteFiles?: ((files: readonly File[]) => void | Promise<void>) | undefined;
    /** Custom Escape-in-idle-normal handler (defaults to `nav.leaveEditor()`). */
    onLeave?: (() => void) | undefined;
    /** Resolve markdown image URLs (e.g. `asset:<sha>.<ext>`) for inline CM6 live preview. */
    resolveImageUrl?: ((address: string) => string | undefined) | undefined;
    /** Additional CodeMirror extensions (e.g., commit-title styling or mention watchers). */
    extraExtensions?: readonly Extension[] | undefined;
    /** Called once the underlying CodeMirror EditorView is mounted. */
    onViewReady?: ((view: EditorView) => void) | undefined;
    onready?: (controls: EditorControls) => void;
  } = $props();

  let host: HTMLDivElement;
  let view: EditorView | undefined;
  let editorHandle = $state<EditorHandle | null>(null);
  let focused = false;
  let mode = "normal";

  const useMarkdown = () => markdownProp ?? !singleLine;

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

  const live = (): EditorView | undefined => view;
  const insertMode = () => vimState()?.insertMode === true;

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
    for (let tries = 0; tries < 3 && !cm.state.vim?.insertMode && !idleNormal(); tries++) {
      Vim.handleKey(cm, "<Esc>", "user");
    }
    if (!cm.state.vim?.insertMode) Vim.handleKey(cm, "i", "user");
  }

  function setText(next: string): void {
    if (!view) return;
    const doc = view.state.doc.toString();
    if (doc === next) return;
    const end = insertMode() ? next.length : Math.max(0, next.length - 1);
    view.dispatch({ changes: { from: 0, to: doc.length, insert: next }, selection: { anchor: end } });
  }

  function getText(): string {
    return view?.state.doc.toString() ?? "";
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

  function insertNewline(editorView: EditorView, shiftKey: boolean): void {
    if (!shiftKey && useMarkdown() && insertNewlineContinueMarkup(editorView)) return;
    editorView.dispatch(editorView.state.replaceSelection("\n"), { scrollIntoView: true });
  }

  function handleTab(editorView: EditorView, shiftKey: boolean): void {
    if (!useMarkdown()) return;
    (shiftKey ? outdentItem : indentItem)(editorView);
  }

  function runKeyAction(action: EditorKeyAction, event: KeyboardEvent): void {
    if (!view) return;
    if (action === "leave") (onLeave ?? (() => nav.leaveEditor()))();
    else if (action === "newline") insertNewline(view, event.shiftKey);
    else if (action === "consume" && event.key === "Tab") handleTab(view, event.shiftKey);
    else if (action === "submit") void submit(false);
    else if (action === "submitAlternate") void submit(true);
  }

  // Capture runs before CodeMirror's own handlers on the content element.
  function onKeydown(event: KeyboardEvent) {
    if (!view || !(event.target instanceof Node) || !view.contentDOM.contains(event.target)) return;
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
    runKeyAction(action, event);
  }

  function buildExtensions(): Extension[] {
    const md = useMarkdown();
    const { fetchLinkTitle, fetchLinkIcon } = getLinkMeta();
    const pasteLink = md ? createLinkPasteHandler(fetchLinkTitle) : undefined;
    const handleTransfer = (data: DataTransfer | null | undefined, event: Event): boolean => {
      if (onPasteFiles) {
        const files = clipboardFiles(data);
        if (files.length > 0) {
          event.preventDefault();
          void onPasteFiles(files);
          return true;
        }
      }
      if (onPasteImage) {
        const file = clipboardImageFile(data);
        if (file) {
          event.preventDefault();
          void onPasteImage(file);
          return true;
        }
      }
      return false;
    };
    const handlePaste = (event: ClipboardEvent, editorView: EditorView): boolean =>
      handleTransfer(event.clipboardData, event) || (pasteLink ? pasteLink(event, editorView) : false);
    const handleDrop = (event: DragEvent): boolean => handleTransfer(event.dataTransfer, event);
    const editorDefaultKeymap = defaultKeymap.filter((binding) => binding.key !== "Mod-Enter");
    return [
      createVimExtension(),
      history(),
      drawSelection(),
      keymap.of([...editorDefaultKeymap, ...historyKeymap]),
      placeholderText(plain(placeholder)),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ "aria-label": plain(placeholder) }),
      EditorView.domEventHandlers({ paste: handlePaste, drop: handleDrop }),
      ...(md ? [createMarkdownExtensions({ fetchLinkIcon, math: true, resolveImageUrl })] : []),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) onChange?.(update.state.doc.toString());
      }),
      ...(extraExtensions ?? []),
    ];
  }

  // invariant-ignore: no-unreasoned-effect -- registers or unregisters this editor with the global nav composer singleton when pane focus changes
  $effect(() => {
    if (!composer || !paneActive || !editorHandle) return;
    return nav.registerComposer(editorHandle);
  });

  onMount(() => {
    view = new EditorView({
      parent: host,
      state: EditorState.create({ doc: initial, extensions: buildExtensions() }),
    });
    const cm = getCM(view);
    cm?.on("vim-mode-change", (event: { mode: string; subMode?: string }) => {
      mode = event.subMode ? `${event.mode} ${event.subMode}` : event.mode;
      if (focused) nav.editorMode = mode;
    });
    let destroyed = false;
    const onFocusIn = () => setFocused(true);
    const onFocusOut = (event: FocusEvent) =>
      afterFocusLoss(host, event, () => {
        if (!destroyed) setFocused(false);
      });
    host.addEventListener("keydown", onKeydown, true);
    host.addEventListener("focusin", onFocusIn);
    host.addEventListener("focusout", onFocusOut);
    editorHandle = { enter };
    onViewReady?.(view);
    onready?.({ enter, submitNow: (alternate?: boolean) => void submit(alternate), setText, getText });
    return () => {
      destroyed = true;
      editorHandle = null;
      host.removeEventListener("keydown", onKeydown, true);
      host.removeEventListener("focusin", onFocusIn);
      host.removeEventListener("focusout", onFocusOut);
      if (focused) {
        focused = false;
        nav.editorMode = null;
        // Transient editors (e.g. an approval/question card that closed mid-sentence) hold plain keys
        // until Esc. Composers unmount on deliberate thread/pane switches and must never deadlock `i`.
        if (!composer) nav.editorLost();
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
    text-decoration: underline dotted var(--color-draft);
    text-decoration-thickness: 1.5px;
    text-underline-offset: 3px;
  }
  .editor :global(.cm-cursor),
  .editor :global(.cm-dropCursor) {
    border-left: 1.5px solid var(--color-foreground);
    margin-left: -0.75px;
  }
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
