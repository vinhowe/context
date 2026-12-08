import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { Compartment, type EditorState, type Extension, Prec, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap } from "@codemirror/view";
import {
  createMarkdownParser,
  createVimExtension,
  findMathSpans,
  type MathSpan,
  scanMarkdownTokens,
  syntaxTreeChanged,
} from "@context/editor";
import { getCM } from "@replit/codemirror-vim";
import { handleEditorUrlPaste } from "./link-unfurl.ts";
import { type LayoutMathFn, LiveMathWidget } from "./live-preview-math.ts";
import { buildLivePreviewTheme } from "./live-preview-theme.ts";
import type { CardStyle } from "#lib/wasm/bridge";

/** Extension compartment for live-toggling `@replit/codemirror-vim` without remounting the editor. */
const vimCompartment = new Compartment();

/** Extension compartment for live-reconfiguring theme, wrapping, and math zoom without destroying `EditorView`. */
const presentationCompartment = new Compartment();

export type VimSubMode = "normal" | "insert" | "replace" | "visual" | "visual-line" | "visual-block";

export interface LivePreviewPresentation {
  layoutMath: LayoutMathFn;
  zoom: number;
  style: CardStyle;
}

export interface LivePreviewConfig extends LivePreviewPresentation {
  vimMode: boolean;
  onClose: () => void;
}

const HIDE_MARK = Decoration.replace({});
const SYNTAX_MARK = Decoration.mark({ class: "cm-lp-syntax" });
const BULLET_MARK = Decoration.mark({ class: "cm-lp-bullet" });
const BOLD_MARK = Decoration.mark({ class: "font-semibold" });
const ITALIC_MARK = Decoration.mark({ class: "italic" });
const CODE_MARK = Decoration.mark({ class: "cm-lp-code" });
const MATH_SRC_MARK = Decoration.mark({ class: "cm-lp-math-src" });

const INLINE_MARKS = {
  code: CODE_MARK,
  bold: BOLD_MARK,
  italic: ITALIC_MARK,
} as const;

function selectionOverlaps(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

function insideReplacedDisplayMath(
  state: EditorState,
  mathSpans: readonly MathSpan[],
  lineFrom: number,
  lineTo: number,
): boolean {
  return mathSpans.some(
    (s) => s.display && !selectionOverlaps(state, s.from, s.to) && lineFrom >= s.from && lineTo <= s.to,
  );
}

function overlapsAnyMath(mathSpans: readonly MathSpan[], from: number, to: number): boolean {
  return mathSpans.some((s) => from < s.to && to > s.from);
}

function addMathDecos(
  state: EditorState,
  spans: readonly MathSpan[],
  config: Pick<LivePreviewPresentation, "layoutMath" | "zoom">,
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

/** Build CodeMirror live-preview decorations using `@context/editor`'s CommonMark AST and math scanners. */
export function buildLiveDecorations(
  state: EditorState,
  config: Pick<LivePreviewPresentation, "layoutMath" | "zoom">,
): DecorationSet {
  const mathSpans = findMathSpans(state.doc.toString());
  const tokens = scanMarkdownTokens(state);
  const decos: Range<Decoration>[] = [];

  addMathDecos(state, mathSpans, config, decos);

  for (const h of tokens.headings) {
    if (insideReplacedDisplayMath(state, mathSpans, h.lineFrom, h.lineTo)) continue;
    const level = Math.min(h.level, 3);
    decos.push(Decoration.line({ class: `cm-lp-h${level}` }).range(h.lineFrom));
    const active = selectionOverlaps(state, h.lineFrom, h.lineTo);
    decos.push((active ? SYNTAX_MARK : HIDE_MARK).range(h.markerFrom, h.markerTo));
  }

  for (const b of tokens.bullets) {
    if (insideReplacedDisplayMath(state, mathSpans, b.lineFrom, b.lineTo)) continue;
    const active = selectionOverlaps(state, b.lineFrom, b.lineTo);
    decos.push((active ? SYNTAX_MARK : BULLET_MARK).range(b.markerFrom, b.markerTo));
  }

  for (const span of tokens.inlines) {
    if (overlapsAnyMath(mathSpans, span.from, span.to)) continue;
    decos.push(INLINE_MARKS[span.kind].range(span.innerFrom, span.innerTo));
    const active = selectionOverlaps(state, span.from, span.to);
    const edge = active ? SYNTAX_MARK : HIDE_MARK;
    decos.push(edge.range(span.from, span.innerFrom));
    decos.push(edge.range(span.innerTo, span.to));
  }

  return Decoration.set(decos, true);
}

/** Normalize a CodeMirror Vim `vim-mode-change` event payload into a canonical `VimSubMode`. */
function parseVimModeEvent(event: { mode?: string; subMode?: string }): VimSubMode {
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

export function isInVimSubMode(view: EditorView): boolean {
  const v = getCM(view)?.state.vim;
  if (!v) return false;
  return (
    v.insertMode ||
    v.visualMode ||
    v.exMode === true ||
    Boolean(v.inputState.operator) ||
    v.inputState.prefixRepeat.length > 0 ||
    v.inputState.keyBuffer.length > 0
  );
}

function buildPresentationExtension(pres: LivePreviewPresentation): Extension {
  const liveField = StateField.define<DecorationSet>({
    create: (state) => buildLiveDecorations(state, pres),
    update: (prev, tr) =>
      tr.docChanged || tr.selection || syntaxTreeChanged(tr) ? buildLiveDecorations(tr.state, pres) : prev,
    provide: (f) => EditorView.decorations.from(f),
  });
  return [
    ...(pres.style.sizing === "auto_width" ? [] : [EditorView.lineWrapping]),
    liveField,
    buildLivePreviewTheme(pres.zoom, pres.style),
  ];
}

/** Build the transaction effect that reconfigures live-preview presentation on an existing `EditorState`. */
export function livePreviewPresentationEffect(pres: LivePreviewPresentation) {
  return presentationCompartment.reconfigure(buildPresentationExtension(pres));
}

/** Reconfigure typography, wrapping, and math zoom in-place without destroying the focused `EditorView`. */
export function reconfigureLivePreviewPresentation(view: EditorView, pres: LivePreviewPresentation): void {
  view.dispatch({
    effects: livePreviewPresentationEffect(pres),
  });
}

/** Create the CodeMirror 6 extension bundle for Obsidian-style Live Preview editing. */
export function createLivePreviewExtensions(config: LivePreviewConfig): Extension[] {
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

  const pasteUrl = EditorView.domEventHandlers({
    paste: (event, view) => {
      const text = event.clipboardData?.getData("text/plain") ?? "";
      if (!handleEditorUrlPaste(view, text)) return false;
      event.preventDefault();
      return true;
    },
  });

  return [
    createMarkdownParser(),
    closeKeys,
    pasteUrl,
    vimCompartment.of(config.vimMode ? createVimExtension({ status: false }) : []),
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    presentationCompartment.of(buildPresentationExtension(config)),
  ];
}
