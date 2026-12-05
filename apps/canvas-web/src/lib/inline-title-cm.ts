/** Lightweight single-line CodeMirror 6 + `@replit/codemirror-vim` helper for canvas title/label editing. */
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { type ChangeSpec, EditorState, type Extension, Prec, Transaction } from "@codemirror/state";
import { EditorView, keymap, placeholder as cmPlaceholder } from "@codemirror/view";
import { createVimExtension } from "@context/editor";
import { getCM, Vim } from "@replit/codemirror-vim";
import { isInVimSubMode, readVimSubMode, subscribeVimSubMode, type VimSubMode } from "./live-preview.ts";

export interface InlineTitleKeyEvent {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
}

export interface InlineTitleCmOptions {
  readonly initialValue: string;
  readonly placeholder?: string | undefined;
  readonly onDocChange?: ((value: string) => void) | undefined;
  readonly onCommit: (value: string) => void;
  readonly onCancel: () => void;
  readonly onVimSubModeChange?: ((mode: VimSubMode | null) => void) | undefined;
}

/** Remove CR/LF characters so single-line titles stay strictly on one line. */
export function stripInlineNewlines(text: string): string {
  return text.replace(/[\r\n]/g, "");
}

/** Transaction filter that strips `\r`/`\n` from any single-line edit or paste while keeping caret placement intact. */
export const singleLineFilter: Extension = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.newDoc.lines <= 1) return tr;
  const specs: ChangeSpec[] = [];
  tr.changes.iterChanges((...[fromA, toA, , , inserted]) => {
    specs.push({ from: fromA, to: toA, insert: stripInlineNewlines(inserted.toString()) });
  });
  const changes = tr.startState.changes(specs);
  const head = Math.min(changes.mapPos(tr.startState.selection.main.head, 1), changes.newLength);
  const userEvent = tr.annotation(Transaction.userEvent);
  return tr.startState.update({
    changes,
    selection: { anchor: head },
    ...(userEvent ? { userEvent } : {}),
  });
});

function isPlainEnter(ev: InlineTitleKeyEvent): boolean {
  return ev.key === "Enter" && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey;
}

function isEscapeStroke(ev: InlineTitleKeyEvent): boolean {
  return ev.key === "Escape" || (Boolean(ev.ctrlKey) && !ev.altKey && !ev.metaKey && ev.key === "[");
}

/** Classify keydown events for single-line CM6 Vim editing (`Enter` commits; clean Normal `Escape`/`Ctrl-[` cancels). */
export function classifyInlineVimKey(ev: InlineTitleKeyEvent, inVimSubMode: boolean): "commit" | "cancel" | "pass" {
  if (ev.isComposing) return "pass";
  if (isPlainEnter(ev)) return "commit";
  return !inVimSubMode && isEscapeStroke(ev) ? "cancel" : "pass";
}

const inlineTitleTheme = EditorView.theme({
  "&": {
    height: "100%",
    width: "100%",
    display: "flex",
    alignItems: "center",
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    overflow: "hidden",
    fontFamily: "inherit",
    lineHeight: "1.25",
    width: "100%",
  },
  ".cm-content": {
    padding: "0",
    caretColor: "currentColor",
  },
  ".cm-line": { padding: "0" },
  ".cm-placeholder": { color: "var(--muted-foreground)" },
});

/** Build the minimal single-line CM6 + Vim extension bundle for inline title/label editing. */
export function createInlineTitleExtensions(opts: Omit<InlineTitleCmOptions, "initialValue">): Extension[] {
  const interceptKeys = Prec.highest(
    EditorView.domEventHandlers({
      keydown: (e, view) => {
        const action = classifyInlineVimKey(e, isInVimSubMode(view));
        if (action === "pass") return false;
        e.preventDefault();
        e.stopPropagation();
        if (action === "commit") opts.onCommit(view.state.doc.toString());
        else opts.onCancel();
        return true;
      },
    }),
  );

  return [
    singleLineFilter,
    interceptKeys,
    createVimExtension({ status: false }),
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    ...(opts.placeholder ? [cmPlaceholder(opts.placeholder)] : []),
    inlineTitleTheme,
    EditorView.updateListener.of((update) => {
      if (update.docChanged) opts.onDocChange?.(update.state.doc.toString());
    }),
  ];
}

/** Enter Vim insert mode and select the full single-line value so typing replaces immediately. */
function enterInlineVimInsert(view: EditorView): void {
  const cm = getCM(view);
  if (cm) Vim.handleKey(cm, "i", "mapping");
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
}

/** Mount a single-line CM6 + Vim editor into `host`, syncing sub-mode updates to `opts.onVimSubModeChange`. */
export function mountInlineVimEditor(
  host: HTMLElement,
  opts: InlineTitleCmOptions,
): { view: EditorView; destroy: () => void } {
  const state = EditorState.create({
    doc: stripInlineNewlines(opts.initialValue),
    extensions: createInlineTitleExtensions(opts),
  });
  const view = new EditorView({ state, parent: host });
  const reportMode = (mode: VimSubMode): void => {
    host.dataset.inlineVimMode = mode;
    opts.onVimSubModeChange?.(mode);
  };
  const unsubscribe = subscribeVimSubMode(view, reportMode);
  enterInlineVimInsert(view);
  reportMode(readVimSubMode(view));
  queueMicrotask(() => view.focus());

  return {
    view,
    destroy: () => {
      unsubscribe();
      delete host.dataset.inlineVimMode;
      opts.onVimSubModeChange?.(null);
      view.destroy();
    },
  };
}
