// Every editing surface is CodeMirror 6 + vim, in the same proportional type as the rest of
// the UI; text that can be markdown is edited in live preview, or plain (mdmode.svelte.ts).
// Hooks connect an editor to the app:
//   submit  — ⌘↵ or :w (or :wq, which also leaves)
//   leave   — Esc from vim normal mode with nothing pending, or :q
//   discard — :q!
//   pin     — :pin [term] (in an entry being written or edited)
//   ref     — gd on a reference's chip: go to its entry (refwidget.ts)
import { EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap, placeholder as placeholderExt } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { createVimExtension, isAtVisualBoundary } from "@context/editor";
import { getCM, Vim, type vimState as VimState } from "@replit/codemirror-vim";
import { dropImage, pasteImage } from "./imagepaste";
import { linkKey } from "./linkpick.svelte";
import { pasteLink } from "./linktitle";
import { markdownEditing } from "./mdmode.svelte";
import { mention, mentionKey } from "./mention.svelte";
import { refAt, refChips } from "./refwidget";

export type VimMode = "normal" | "insert" | "visual" | "replace";

export interface EditorHooks {
  submit?: () => void;
  leave?: () => void;
  discard?: () => void;
  /** :pin [term]: what's in this editor, pinned (the words after :pin are the term). */
  pin?: (term: string) => void;
  /** gd on a reference's chip: its entry. */
  ref?: (entry: string) => void;
  /** gt or gT (vim's next and previous tab), where there are tabs: the writing window's. */
  tab?: (step: 1 | -1) => void;
  /** Text or cursor moved (for inline pickers that watch what's before the cursor). */
  cursor?: (view: EditorView) => void;
  /** The text changed (drafts.ts keeps it, so nothing typed is lost). */
  change?: (text: string) => void;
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
  // argString is missing when nothing follows the command (whatever the types say).
  Vim.defineEx("pin", "pin", (cm: object, params: { argString?: string }) => {
    hooksOf(cm)?.pin?.(params.argString?.trim() ?? "");
  });
  // gd on a chip: to its entry (ahead of vim's own gd, which finds a declaration: not in prose).
  Vim.defineAction("followRef", (cm: { cm6?: EditorView }) => {
    const view = cm.cm6;
    const entry = view && refAt(view.state, view.state.selection.main.head);
    if (entry) hooksOf(cm)?.ref?.(entry);
  });
  Vim.mapCommand("gd", "action", "followRef", {}, { context: "normal" });
  for (const [keys, step] of [
    ["gt", 1],
    ["gT", -1],
  ] as const) {
    Vim.defineAction(`tab${keys}`, (cm: object) => hooksOf(cm)?.tab?.(step));
    Vim.mapCommand(keys, "action", `tab${keys}`, {}, { context: "normal" });
  }
  Vim.defineEx("quit", "q", (cm: object, params: { argString?: string }) => {
    const h = hooksOf(cm);
    if (params.argString?.trim().startsWith("!")) (h?.discard ?? h?.leave)?.();
    else h?.leave?.();
  });
}

const theme = EditorView.theme({
  "&": { color: "var(--color-foreground)", backgroundColor: "transparent", fontSize: "13px" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { lineHeight: "1.45", overflow: "auto" },
  ".cm-content": { padding: "0", caretColor: "var(--color-foreground)" },
  // Match `.prose-entry` wrapping: CM6's default `break-spaces` counts a word's trailing space at
  // the wrap edge against the line width, reflowing prose earlier than `white-space: normal`.
  ".cm-lineWrapping": { whiteSpace: "pre-wrap", wordBreak: "normal" },
  ".cm-line": { padding: "0" },
  // (A placeholder is the interface's copy, marked as draft with dotted amber underline.)
  ".cm-placeholder": {
    color: "var(--color-muted-foreground)",
    textDecoration: "underline dotted var(--color-draft)",
    textDecorationThickness: "1.5px",
    textUnderlineOffset: "3px",
  },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--color-foreground)", borderLeftWidth: "1.5px" },
  ".cm-fat-cursor": {
    background: "var(--color-primary) !important",
    color: "var(--color-primary-foreground) !important",
  },
  "&:not(.cm-focused) .cm-fat-cursor": {
    background: "none !important",
    outline: "none !important",
    color: "inherit !important",
  },
  "&:not(.cm-focused) .cm-cursorLayer": { display: "none" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    background: "color-mix(in oklab, var(--color-ring) 35%, transparent) !important",
  },
  // vim's own ex/command panel, styled to sit in the column
  ".cm-panels": { backgroundColor: "transparent", color: "var(--color-muted-foreground)", fontSize: "13px" },
  ".cm-panels-bottom": { borderTop: "1px solid var(--color-border)" },
  ".cm-vim-panel input": { color: "var(--color-foreground)", fontFamily: "inherit" },
});

/** The vim state behind an editor (none until vim has set it up). */
function vimState(view: EditorView): VimState | null | undefined {
  return getCM(view)?.state.vim;
}

/** Vim in normal mode with nothing pending: no operator, count or half-typed command. */
function vimIdle(view: EditorView): boolean {
  const v = vimState(view);
  if (!v || v.insertMode || v.visualMode) return false;
  const input = v.inputState;
  return !input.operator && !input.keyBuffer.length && !input.prefixRepeat.length;
}

/** Escape that leaves the editor once vim has nothing left to do with it. */
function leaveOnEscape(hooks: EditorHooks): Extension {
  return Prec.highest(
    keymap.of([
      {
        key: "Escape",
        run: (view) => {
          if (!vimIdle(view)) return false;
          hooks.leave?.();
          return true;
        },
      },
    ]),
  );
}

const BOUNDARY_KEYS: Record<string, 1 | -1> = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 };

/** Which way a key would leave the text: j/k (↓/↑) on the last/first shown line, in vim normal
 *  mode with nothing pending. 0 when it stays inside (including between wrapped rows). */
function boundaryDir(view: EditorView, e: KeyboardEvent): 1 | -1 | 0 {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return 0;
  const dir = BOUNDARY_KEYS[e.key] ?? 0;
  if (!dir || !vimIdle(view)) return 0;
  return isAtVisualBoundary(view, dir) ? dir : 0;
}

/** j/k (↓/↑) at the edge of the text hand off to the neighboring entry. Listens in the capture
 *  phase on the editor's DOM: vim consumes j/k before any CodeMirror keymap, whatever its
 *  precedence. */
function installBoundary(view: EditorView, boundary: (dir: 1 | -1) => boolean): void {
  view.dom.addEventListener(
    "keydown",
    (e) => {
      const dir = boundaryDir(view, e);
      if (!dir || !boundary(dir)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true },
  );
}

interface KeySpec {
  key: string;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
}

function parseKeySpec(spec: string): KeySpec {
  const mac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
  const parts = spec.split("-");
  const key = parts.pop() ?? "";
  const mods = new Set(parts.map((m) => m.toLowerCase()));
  const mod = mods.has("mod");
  return {
    key,
    ctrl: mods.has("ctrl") || (mod && !mac),
    meta: mods.has("meta") || (mod && mac),
    shift: mods.has("shift"),
    alt: mods.has("alt"),
  };
}

function matchesKey(e: KeyboardEvent, spec: KeySpec): boolean {
  const modsOk =
    e.ctrlKey === spec.ctrl && e.metaKey === spec.meta && e.shiftKey === spec.shift && e.altKey === spec.alt;
  if (!modsOk) return false;
  return spec.key.length === 1 ? e.key.toLowerCase() === spec.key.toLowerCase() : e.key === spec.key;
}

/** ⌘↵ submits; the app's extra keys (e.g. "Mod-1", "Ctrl-t") come before vim. Uses a high-priority
 *  DOM handler rather than `keymap.of`, because `keymap` dispatches at default precedence after
 *  `@replit/codemirror-vim`'s plugin handler (which would swallow keys vim binds, such as ⌃T). */
function appKeys(hooks: EditorHooks): Extension {
  const bindings = [
    // (An editor's own keys first: a writing window takes ⌘↵ to save and close.)
    ...(hooks.keys ?? []).map((k) => ({ spec: parseKeySpec(k.key), run: k.run })),
    {
      spec: parseKeySpec("Mod-Enter"),
      run: () => {
        hooks.submit?.();
        return true;
      },
    },
  ];
  return Prec.highest(
    EditorView.domEventHandlers({
      keydown: (e) => bindings.some((b) => matchesKey(e, b.spec) && b.run()),
    }),
  );
}

function listen(hooks: EditorHooks): Extension {
  return EditorView.updateListener.of((u) => {
    if (u.docChanged || u.selectionSet) hooks.cursor?.(u.view);
    if (u.docChanged) hooks.change?.(u.state.doc.toString());
    if (u.focusChanged) hooks.focus?.(u.view.hasFocus);
  });
}

export interface EditorOptions {
  doc?: string;
  placeholder?: string;
  hooks: EditorHooks;
  /** Enter insert mode at the start or end. */
  insert?: "start" | "end" | false;
  /** Without insert: where to put the (normal-mode) cursor: the start, the last line, or a place. */
  cursor?: "start" | "end" | number;
  /** One line that scrolls sideways (the command line) instead of wrapping. */
  oneLine?: boolean;
}

/** What's typed: what you write in the prose font (Source Serif normalized to 0.52 x-height); a command or a filter, DM Sans. */
const bodyFont = EditorView.theme({
  ".cm-scroller": { fontFamily: "var(--font-prose)", fontSizeAdjust: "0.52" },
});
const plainFont = EditorView.theme({
  ".cm-scroller": { fontFamily: "var(--font-sans)", fontSizeAdjust: "0.52" },
});

export function createEditor(parent: HTMLElement, opts: EditorOptions): EditorView {
  defineEx();
  const { hooks } = opts;
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: opts.doc ?? "",
      extensions: [
        createVimExtension({ status: false }),
        leaveOnEscape(hooks),
        appKeys(hooks),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        theme,
        opts.oneLine ? plainFont : bodyFont,
        opts.oneLine
          ? []
          : [
              EditorView.lineWrapping,
              EditorView.domEventHandlers({ paste: (e, v) => pasteImage(e, v) || pasteLink(e, v), drop: dropImage }),
              markdownEditing(),
              refChips,
            ],
        placeholderExt(opts.placeholder ?? ""),
        listen(hooks),
      ],
    }),
  });
  if (hooks.boundary) installBoundary(view, hooks.boundary);
  const cm = getCM(view);
  if (cm) {
    hooksByCm.set(cm, hooks);
    cm.on("vim-mode-change", (e: { mode: VimMode }) => hooks.mode?.(e.mode));
  }
  placeCursor(view, opts);
  return view;
}

function placeCursor(view: EditorView, { insert, cursor }: EditorOptions): void {
  const { doc } = view.state;
  if (insert) {
    view.dispatch({ selection: { anchor: insert === "start" ? 0 : doc.length } });
    enterInsert(view);
  } else if (typeof cursor === "number") {
    view.dispatch({ selection: { anchor: Math.min(cursor, doc.length) }, scrollIntoView: true });
  } else if (cursor) {
    view.dispatch({ selection: { anchor: cursor === "start" ? 0 : doc.line(doc.lines).from } });
  }
}

export function enterInsert(view: EditorView): void {
  const cm = getCM(view);
  if (cm && !vimState(view)?.insertMode) Vim.handleKey(cm, "i", "user");
}

export function exitInsert(view: EditorView): void {
  const cm = getCM(view);
  if (cm && vimState(view)?.insertMode) Vim.handleKey(cm, "<Esc>", "user");
}

/** Replace the text, with the cursor at its end (in normal mode, on its last character, where
 *  vim keeps it). */
export function setDoc(view: EditorView, text: string): void {
  const end = vimState(view)?.insertMode ? text.length : Math.max(0, text.length - 1);
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: end } });
}

export const isPlainKey = (e: KeyboardEvent): boolean => !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;

/** Capture-phase keydown wiring for the inline `[[` and `#` pickers plus editor-specific fallbacks. */
export function attachEditorPickers(
  el: HTMLElement,
  getView: () => EditorView | undefined,
  opts: { scopedMention?: boolean; extra?: (e: KeyboardEvent) => boolean } = {},
): void {
  el.addEventListener(
    "keydown",
    (e) => {
      const v = getView();
      const tookLink = Boolean(v && linkKey(e, v));
      const tookMention = !tookLink && (!opts.scopedMention || mention.target?.editor === v) && mentionKey(e);
      if (!tookLink && !tookMention && !opts.extra?.(e)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true },
  );
}
