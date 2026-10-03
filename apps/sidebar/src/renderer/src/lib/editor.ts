// Every editing surface is CodeMirror 6 + vim, in the same proportional type as the rest of
// the UI. Hooks connect an editor to the app:
//   submit  — ⌘↵ or :w (or :wq, which also leaves)
//   leave   — Esc from vim normal mode with nothing pending, or :q
//   discard — :q!
import { EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap, placeholder as placeholderExt } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { vim, getCM, Vim } from "@replit/codemirror-vim";

export type VimMode = "normal" | "insert" | "visual" | "replace";

export interface EditorHooks {
  submit?: () => void;
  leave?: () => void;
  discard?: () => void;
  change?: (text: string) => void;
  /** Text or cursor moved (for inline pickers that watch what's before the cursor). */
  cursor?: (view: EditorView) => void;
  mode?: (mode: VimMode) => void;
  focus?: (focused: boolean) => void;
  /** j/k (or ↓/↑) in vim normal mode past the last/first line: move to the next/previous
   *  entry. Makes a list of entries edit like one vim buffer. */
  boundary?: (dir: 1 | -1) => boolean;
  /** Extra keys (e.g. "Mod-1"), checked before vim. Return true to consume. */
  keys?: { key: string; run: () => boolean }[];
}

const hooksByCm = new WeakMap<object, EditorHooks>();
let exReady = false;

function defineEx(): void {
  if (exReady) return;
  exReady = true;
  const hooksOf = (cm: object) => hooksByCm.get(cm);
  Vim.defineEx("write", "w", (cm: object) => hooksOf(cm)?.submit?.());
  Vim.defineEx("wq", "wq", (cm: object) => {
    hooksOf(cm)?.submit?.();
    hooksOf(cm)?.leave?.();
  });
  Vim.defineEx("quit", "q", (cm: object, params: { argString?: string }) => {
    const h = hooksOf(cm);
    if (params?.argString?.trim().startsWith("!")) (h?.discard ?? h?.leave)?.();
    else h?.leave?.();
  });
}

const theme = EditorView.theme({
  "&": { color: "var(--foreground)", backgroundColor: "transparent", fontSize: "12px" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.625", overflow: "auto" },
  ".cm-content": { padding: "0", caretColor: "var(--foreground)" },
  ".cm-line": { padding: "0" },
  ".cm-placeholder": { color: "var(--muted-foreground)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--foreground)", borderLeftWidth: "1.5px" },
  ".cm-fat-cursor": { background: "var(--primary) !important", color: "var(--primary-foreground) !important" },
  "&:not(.cm-focused) .cm-fat-cursor": { background: "none !important", outline: "none !important", color: "inherit !important" },
  "&:not(.cm-focused) .cm-cursorLayer": { display: "none" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    background: "color-mix(in oklab, var(--ring) 35%, transparent) !important",
  },
  // vim's own ex/command panel, styled to sit in the column
  ".cm-panels": { backgroundColor: "transparent", color: "var(--muted-foreground)", fontSize: "12px" },
  ".cm-panels-bottom": { borderTop: "1px solid var(--border)" },
  ".cm-vim-panel input": { color: "var(--foreground)", fontFamily: "inherit" },
});

/** Escape that leaves the editor once vim has nothing left to do with it. */
function leaveOnEscape(hooks: EditorHooks): Extension {
  return Prec.highest(
    keymap.of([
      {
        key: "Escape",
        run: (view) => {
          const vimState = (getCM(view)?.state as { vim?: any } | undefined)?.vim;
          if (!vimState) return false;
          const idle =
            !vimState.insertMode &&
            !vimState.visualMode &&
            !vimState.inputState?.operator &&
            !(vimState.inputState?.keyBuffer?.length > 0) &&
            !(vimState.inputState?.prefixRepeat?.length > 0);
          if (!idle) return false;
          hooks.leave?.();
          return true;
        },
      },
    ]),
  );
}

/** j/k (↓/↑) at the edge of the text hand off to the neighboring entry, in vim normal mode with
 *  nothing pending. Listens in the capture phase on the editor's DOM: vim consumes j/k before any
 *  CodeMirror keymap, whatever its precedence. */
function installBoundary(view: EditorView, hooks: EditorHooks): void {
  if (!hooks.boundary) return;
  view.dom.addEventListener(
    "keydown",
    (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const dir = e.key === "j" || e.key === "ArrowDown" ? 1 : e.key === "k" || e.key === "ArrowUp" ? -1 : 0;
      if (!dir) return;
      const vimState = (getCM(view)?.state as { vim?: any } | undefined)?.vim;
      if (!vimState || vimState.insertMode || vimState.visualMode) return;
      const input = vimState.inputState;
      if (input?.operator || input?.keyBuffer?.length || input?.prefixRepeat?.length) return;
      const line = view.state.doc.lineAt(view.state.selection.main.head).number;
      if (dir > 0 ? line < view.state.doc.lines : line > 1) return;
      if (!hooks.boundary!(dir)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true },
  );
}

export function createEditor(
  parent: HTMLElement,
  opts: {
    doc?: string;
    placeholder?: string;
    hooks: EditorHooks;
    /** Enter insert mode at the start or end. */
    insert?: boolean | "start" | "end";
    /** Without insert: where to put the (normal-mode) cursor. */
    cursor?: "start" | "end";
  },
): EditorView {
  defineEx();
  const { hooks } = opts;
  const extra = Prec.highest(
    keymap.of([
      {
        key: "Mod-Enter",
        run: () => {
          hooks.submit?.();
          return true;
        },
      },
      ...(hooks.keys ?? []).map((k) => ({ key: k.key, run: () => k.run() })),
    ]),
  );
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: opts.doc ?? "",
      extensions: [
        vim({ status: false }),
        leaveOnEscape(hooks),
        extra,
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        theme,
        EditorView.lineWrapping,
        placeholderExt(opts.placeholder ?? ""),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) hooks.change?.(u.state.doc.toString());
          if (u.docChanged || u.selectionSet) hooks.cursor?.(u.view);
          if (u.focusChanged) hooks.focus?.(u.view.hasFocus);
        }),
      ],
    }),
  });
  installBoundary(view, hooks);
  const cm = getCM(view);
  if (cm) {
    hooksByCm.set(cm, hooks);
    cm.on("vim-mode-change", (e: { mode: VimMode }) => hooks.mode?.(e.mode));
  }
  if (opts.insert) {
    const at = opts.insert === "start" ? 0 : view.state.doc.length;
    view.dispatch({ selection: { anchor: at } });
    enterInsert(view);
  } else if (opts.cursor) {
    const doc = view.state.doc;
    const at = opts.cursor === "start" ? 0 : doc.line(doc.lines).from;
    view.dispatch({ selection: { anchor: at } });
  }
  return view;
}

export function enterInsert(view: EditorView): void {
  const cm = getCM(view);
  const vimState = (cm?.state as { vim?: any } | undefined)?.vim;
  if (cm && !vimState?.insertMode) Vim.handleKey(cm, "i", "user");
}

export function exitInsert(view: EditorView): void {
  const cm = getCM(view);
  const vimState = (cm?.state as { vim?: any } | undefined)?.vim;
  if (cm && vimState?.insertMode) Vim.handleKey(cm, "<Esc>", "user");
}

export function setDoc(view: EditorView, text: string): void {
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length } });
}
