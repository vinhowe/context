// Math live-preview decoration builder used by mdlive.ts: replaces untouched $...$ / $$...$$
// spans inline/block with click-to-edit KaTeX widgets, shows an inline KaTeX preview next to
// active single-$ math, and shows a block KaTeX preview below active/unclosed $$...$$ math.
import type { EditorState, Range } from "@codemirror/state";
import { Decoration } from "@codemirror/view";
import { findMathSpans, findUnclosedDisplayMath, type MathSpan } from "./math.ts";
import { MathWidget } from "./mdwidgets.ts";

export interface TextSpan {
  readonly from: number;
  readonly to: number;
}

const MATH_SRC = Decoration.mark({ class: "cm-md-math-src" });

function overlapsAny(span: TextSpan, blocked: readonly TextSpan[]): boolean {
  return blocked.some((h) => span.from < h.to && span.to > h.from);
}

function isOwnLines(state: EditorState, from: number, to: number): boolean {
  return from === state.doc.lineAt(from).from && to === state.doc.lineAt(to).to;
}

function addActiveMathPreview(
  state: EditorState,
  span: MathSpan,
  previewLines: Set<number>,
  decos: Range<Decoration>[],
): void {
  decos.push(MATH_SRC.range(span.from, span.to));
  const preview = new MathWidget({ latex: span.latex, display: span.display, caretTarget: null, isPreview: true });
  if (!span.display) {
    decos.push(Decoration.widget({ widget: preview, side: 1 }).range(span.to));
    return;
  }
  const endLine = state.doc.lineAt(span.to);
  if (previewLines.has(endLine.number)) return;
  previewLines.add(endLine.number);
  decos.push(Decoration.widget({ widget: preview, block: true, side: 1 }).range(endLine.to));
}

function replaceWithMath(state: EditorState, span: MathSpan): Range<Decoration> {
  const widget = new MathWidget({
    latex: span.latex,
    display: span.display,
    caretTarget: span.from + (span.display ? 2 : 1),
  });
  const block = span.display && isOwnLines(state, span.from, span.to);
  return Decoration.replace({ widget, ...(block ? { block: true } : {}) }).range(span.from, span.to);
}

export function collectMathDecorations(opts: {
  readonly state: EditorState;
  readonly focused: boolean;
  readonly enabled: boolean;
  readonly touched: (from: number, to: number) => boolean;
  readonly htmlRanges: readonly TextSpan[];
}): { ranges: TextSpan[]; decos: Range<Decoration>[] } {
  if (!opts.enabled) return { ranges: [], decos: [] };
  const docText = opts.state.doc.toString();
  const ranges: TextSpan[] = [];
  const decos: Range<Decoration>[] = [];
  const previewLines = new Set<number>();
  let touchedAny = false;
  for (const span of findMathSpans(docText)) {
    if (overlapsAny(span, opts.htmlRanges)) continue;
    if (opts.touched(span.from, span.to)) {
      touchedAny = true;
      addActiveMathPreview(opts.state, span, previewLines, decos);
    } else {
      ranges.push({ from: span.from, to: span.to });
      decos.push(replaceWithMath(opts.state, span));
    }
  }
  if (opts.focused && !touchedAny) {
    const unclosed = findUnclosedDisplayMath(docText, opts.state.selection.main.head);
    if (unclosed && !overlapsAny(unclosed, opts.htmlRanges)) {
      addActiveMathPreview(opts.state, unclosed, previewLines, decos);
    }
  }
  return { ranges, decos };
}
