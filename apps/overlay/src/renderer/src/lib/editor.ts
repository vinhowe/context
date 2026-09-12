import { EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { vim, getCM, Vim } from "@replit/codemirror-vim";

// CM's internal DOM is styled via its own theme API (not Tailwind classes).
// Berkeley Mono lives here — the only monospace surface in the app.
const theme = EditorView.theme({
  "&": {
    backgroundColor: "transparent",
    color: "#f3f4f6",
    fontSize: "15px",
    fontFamily: '"Berkeley Mono", monospace',
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.55" },
  ".cm-content": { padding: "0", caretColor: "#e5e7eb" },
  ".cm-placeholder": { color: "#8a8f98" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "#e5e7eb" },
  // vim block cursor in normal mode
  ".cm-fat-cursor": { background: "#6ee7b7", color: "#0b0b0c" },
});

export interface EditorCallbacks {
  /** Cmd/Ctrl+Enter with text — submit the capture. */
  onSubmit: (text: string) => void;
  /** Cmd/Ctrl+Enter with an empty editor — used to confirm a pending action. */
  onEmptySubmit: () => void;
  /** Shift+Escape — dismiss the overlay (plain Escape belongs to vim). */
  onClose: () => void;
  /** Content changed (for auto-resize). */
  onChange: () => void;
  /** Cmd/Ctrl+Up — scrub to an older session. */
  onHistoryPrev: () => void;
  /** Cmd/Ctrl+Down — scrub to a newer session (past newest = fresh compose). */
  onHistoryNext: () => void;
  /** Plain Enter. Return true to consume it (thread mode submits on Enter); false = newline. */
  onEnter: () => boolean;
  /** Up/Down arrows. Return true to consume (palette selection); false = normal cursor move. */
  onArrow: (delta: number) => boolean;
}

export function createEditor(parent: HTMLElement, cb: EditorCallbacks): EditorView {
  // High precedence so these win over vim's own key handling.
  const commandKeys = Prec.highest(
    keymap.of([
      {
        key: "Mod-Enter",
        run: (view) => {
          const text = view.state.doc.toString().trim();
          if (text) cb.onSubmit(text);
          else cb.onEmptySubmit();
          return true;
        },
      },
      {
        key: "Shift-Escape",
        run: () => {
          cb.onClose();
          return true;
        },
      },
      { key: "Enter", run: () => cb.onEnter() },
      { key: "ArrowUp", run: () => cb.onArrow(-1) },
      { key: "ArrowDown", run: () => cb.onArrow(1) },
      {
        key: "Mod-ArrowUp",
        run: () => {
          cb.onHistoryPrev();
          return true;
        },
      },
      {
        key: "Mod-ArrowDown",
        run: () => {
          cb.onHistoryNext();
          return true;
        },
      },
    ]),
  );

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: "",
      extensions: [
        vim(), // must precede other keymaps
        commandKeys,
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        theme,
        EditorView.lineWrapping,
        EditorView.updateListener.of((u) => {
          if (u.docChanged || u.geometryChanged) cb.onChange();
        }),
      ],
    }),
  });

  // Quick-capture bar: start in insert mode so you can type immediately.
  enterInsert(view);
  return view;
}

/** Replace the document and leave the cursor at the end, in insert mode. */
export function setDoc(view: EditorView, text: string): void {
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length } });
  enterInsert(view);
  view.dispatch({ selection: { anchor: view.state.doc.length } });
}

/** Put vim into insert mode (used on open and after each summon). */
export function enterInsert(view: EditorView): void {
  const cm = getCM(view);
  if (cm && (Vim as any).getVimGlobalState) {
    // No-op guard; below is the actual mode switch.
  }
  if (cm) {
    try {
      (Vim as any).exitVisualMode?.(cm, false);
    } catch {
      /* ignore */
    }
    Vim.handleKey(cm, "i", "user");
  }
}
