import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { Compartment, type EditorState, type Extension, Prec, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap } from "@codemirror/view";
import { createVimExtension } from "@context/editor";
import { getCM } from "@replit/codemirror-vim";
import { findMathSpans, type LayoutMathFn, LiveMathWidget, type MathSpan } from "#lib/live-preview-math";
import { buildLivePreviewTheme } from "#lib/live-preview-theme";
import type { CardStyle } from "#lib/wasm/bridge";

/** Extension compartment for live-toggling `@replit/codemirror-vim` without remounting the editor. */
const vimCompartment = new Compartment();

export type VimSubMode = "normal" | "insert" | "replace" | "visual" | "visual-line" | "visual-block";

export interface LivePreviewConfig {
  layoutMath: LayoutMathFn;
  zoom: number;
  style: CardStyle;
  vimMode: boolean;
  onClose: () => void;
}

const HIDE_MARK = Decoration.replace({});
const SYNTAX_MARK = Decoration.mark({ class: "cm-lp-syntax" });
const BOLD_MARK = Decoration.mark({ class: "font-semibold" });
const ITALIC_MARK = Decoration.mark({ class: "italic" });
const CODE_MARK = Decoration.mark({ class: "cm-lp-code" });
const MATH_SRC_MARK = Decoration.mark({ class: "cm-lp-math-src" });

function selectionOverlaps(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

function addHeadingDeco(
  state: EditorState,
  line: { from: number; to: number; text: string },
  out: Range<Decoration>[],
): void {
  const match = /^(#{1,6})\s/.exec(line.text);
  if (!match) return;
  const level = Math.min(match[1]?.length ?? 1, 3);
  const markerEnd = line.from + match[0].length;
  out.push(Decoration.line({ class: `cm-lp-h${level}` }).range(line.from));
  const active = selectionOverlaps(state, line.from, line.to);
  out.push((active ? SYNTAX_MARK : HIDE_MARK).range(line.from, markerEnd));
}

function addListDeco(
  state: EditorState,
  line: { from: number; to: number; text: string },
  out: Range<Decoration>[],
): void {
  const match = /^(\s*)([-*])\s/.exec(line.text);
  if (!match) return;
  const indentLen = match[1]?.length ?? 0;
  const markerFrom = line.from + indentLen;
  const markerTo = line.from + match[0].length;
  const active = selectionOverlaps(state, line.from, line.to);
  if (active) {
    out.push(SYNTAX_MARK.range(markerFrom, markerTo));
  } else {
    out.push(Decoration.mark({ class: "cm-lp-bullet" }).range(markerFrom, markerTo));
  }
}

function addInlinePattern(
  opts: {
    state: EditorState;
    lineFrom: number;
    text: string;
    regex: RegExp;
    delimLen: number;
    mark: Decoration;
    skipRanges: MathSpan[];
  },
  out: Range<Decoration>[],
): void {
  const { state, lineFrom, text, regex, delimLen, mark, skipRanges } = opts;
  regex.lastIndex = 0;
  for (let m = regex.exec(text); m !== null; m = regex.exec(text)) {
    const absFrom = lineFrom + m.index;
    const absTo = absFrom + m[0].length;
    if (skipRanges.some((s) => absFrom < s.to && absTo > s.from)) continue;
    const innerFrom = absFrom + delimLen;
    const innerTo = absTo - delimLen;
    if (innerTo <= innerFrom) continue;

    out.push(mark.range(innerFrom, innerTo));
    const active = selectionOverlaps(state, absFrom, absTo);
    const edge = active ? SYNTAX_MARK : HIDE_MARK;
    out.push(edge.range(absFrom, innerFrom));
    out.push(edge.range(innerTo, absTo));
  }
}

function addMathDecos(
  state: EditorState,
  spans: MathSpan[],
  config: LivePreviewConfig,
  out: Range<Decoration>[],
): void {
  for (const span of spans) {
    const active = selectionOverlaps(state, span.from, span.to);
    if (!active) {
      const widget = new LiveMathWidget({
        latex: span.latex,
        display: span.display,
        zoom: config.zoom,
        layoutMath: config.layoutMath,
        caretTarget: span.from + (span.display ? 2 : 1),
      });
      out.push(Decoration.replace({ widget, block: span.display }).range(span.from, span.to));
      continue;
    }

    out.push(MATH_SRC_MARK.range(span.from, span.to));
    if (span.display) {
      const preview = new LiveMathWidget({
        latex: span.latex,
        display: true,
        zoom: config.zoom,
        layoutMath: config.layoutMath,
        caretTarget: null,
        isPreview: true,
      });
      const endLine = state.doc.lineAt(span.to);
      out.push(Decoration.widget({ widget: preview, block: true, side: 1 }).range(endLine.to));
    }
  }
}

function buildLiveDecorations(state: EditorState, config: LivePreviewConfig): DecorationSet {
  const docText = state.doc.toString();
  const mathSpans = findMathSpans(docText);
  const decos: Range<Decoration>[] = [];

  addMathDecos(state, mathSpans, config, decos);

  for (let i = 1; i <= state.doc.lines; i += 1) {
    const line = state.doc.line(i);
    if (
      mathSpans.some(
        (s) => s.display && !selectionOverlaps(state, s.from, s.to) && line.from >= s.from && line.to <= s.to,
      )
    ) {
      continue;
    }
    addHeadingDeco(state, line, decos);
    addListDeco(state, line, decos);
    addInlinePattern(
      {
        state,
        lineFrom: line.from,
        text: line.text,
        regex: /`([^`\n]+)`/g,
        delimLen: 1,
        mark: CODE_MARK,
        skipRanges: mathSpans,
      },
      decos,
    );
    addInlinePattern(
      {
        state,
        lineFrom: line.from,
        text: line.text,
        regex: /\*\*([^*\n]+)\*\*/g,
        delimLen: 2,
        mark: BOLD_MARK,
        skipRanges: mathSpans,
      },
      decos,
    );
    addInlinePattern(
      {
        state,
        lineFrom: line.from,
        text: line.text,
        regex: /(?<!\*)\*([^*\n]+)\*(?!\*)/g,
        delimLen: 1,
        mark: ITALIC_MARK,
        skipRanges: mathSpans,
      },
      decos,
    );
  }

  return Decoration.set(decos, true);
}

/** Normalize a CodeMirror Vim `vim-mode-change` event payload into a canonical `VimSubMode`. */
export function parseVimModeEvent(event: { mode?: string; subMode?: string }): VimSubMode {
  if (event.mode === "insert") return "insert";
  if (event.mode === "replace") return "replace";
  if (event.mode === "visual") {
    if (event.subMode === "linewise") return "visual-line";
    if (event.subMode === "blockwise") return "visual-block";
    return "visual";
  }
  return "normal";
}

/** Read the current CodeMirror Vim sub-mode for global status badges and Escape gating. */
export function readVimSubMode(view: EditorView): VimSubMode {
  const cm = getCM(view);
  const v = cm?.state.vim;
  if (!v) return "normal";
  if (v.insertMode) return cm.state.overwrite || v.mode === "replace" ? "replace" : "insert";
  if (v.mode === "replace") return "replace";
  if (v.visualBlock) return "visual-block";
  if (v.visualLine) return "visual-line";
  if (v.visualMode) return "visual";
  return "normal";
}

/** Subscribe to synchronous CodeMirror Vim mode transitions on an active editor view. */
export function subscribeVimSubMode(view: EditorView, onChange: (mode: VimSubMode) => void): () => void {
  const cm = getCM(view);
  if (!cm) return () => undefined;
  const listener = (event: { mode?: string; subMode?: string }) => {
    onChange(parseVimModeEvent(event));
  };
  cm.on("vim-mode-change", listener);
  return () => cm.off("vim-mode-change", listener);
}

/** Toggle `@replit/codemirror-vim` live inside an already-mounted card editor. */
export function reconfigureVimMode(view: EditorView, enabled: boolean): void {
  view.dispatch({
    effects: vimCompartment.reconfigure(enabled ? createVimExtension({ status: false }) : []),
  });
}

function isInVimSubMode(view: EditorView): boolean {
  const v = getCM(view)?.state.vim;
  if (!v) return false;
  return (
    v.insertMode ||
    v.visualMode ||
    v.exMode === true ||
    Boolean(v.inputState.operator) ||
    v.inputState.prefixRepeat.length > 0
  );
}

/** Create the CodeMirror 6 extension bundle for Obsidian-style Live Preview editing. */
export function createLivePreviewExtensions(config: LivePreviewConfig): Extension[] {
  const liveField = StateField.define<DecorationSet>({
    create: (state) => buildLiveDecorations(state, config),
    update: (prev, tr) => (tr.docChanged || tr.selection ? buildLiveDecorations(tr.state, config) : prev),
    provide: (f) => EditorView.decorations.from(f),
  });

  // In Vim mode: Escape drops Insert/Visual/pending-operator -> Normal; Escape in clean Normal exits card.
  const closeKeys = Prec.high(
    keymap.of([
      {
        key: "Escape",
        run: (view) => {
          if (isInVimSubMode(view)) return false;
          config.onClose();
          return true;
        },
      },
      {
        key: "Mod-Enter",
        run: () => {
          config.onClose();
          return true;
        },
      },
    ]),
  );

  return [
    closeKeys,
    vimCompartment.of(config.vimMode ? createVimExtension({ status: false }) : []),
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    ...(config.style.sizing === "auto_width" ? [] : [EditorView.lineWrapping]),
    liveField,
    buildLivePreviewTheme(config.zoom, config.style),
  ];
}
