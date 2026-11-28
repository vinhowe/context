// Live preview, as Obsidian does it: markdown's markup (# ** _ ` > - [ ](url) and code fences)
// is hidden except on the lines the cursor or the selection is on, so you read text as it will
// show and edit it as written. Only decorations: the text itself is never changed.
import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from "@codemirror/view";
import type { SyntaxNode, SyntaxNodeRef } from "@lezer/common";
import type { FetchLinkIcon } from "./links";
import { findMathSpans } from "./math";
import { Bullet, Check } from "./mdstyle";
import {
  cachedFavicon,
  FaviconWidget,
  htmlLines,
  isHtml,
  linesOf,
  loadFavicon,
  MathWidget,
  picture,
} from "./mdwidgets";

export interface LivePreviewOptions {
  /** Render sanitized HTML for inline/block HTML nodes off the cursor's lines. */
  readonly renderHtml?: ((source: string) => string) | undefined;
  /** Resolve a markdown image URL to a displayable `src` (defaults to `https?://`). */
  readonly resolveImageUrl?: ((address: string) => string | undefined) | undefined;
  /** Fetch a site favicon data URL to render inline before web links off the cursor's lines. */
  readonly fetchLinkIcon?: FetchLinkIcon | undefined;
  /** Render `$...$` and `$$...$$` KaTeX widgets off the cursor's lines (default `true`). */
  readonly math?: boolean | undefined;
}

interface Span {
  from: number;
  to: number;
}

interface Walk {
  state: EditorState;
  options: LivePreviewOptions;
  shown: (pos: number) => boolean;
  touched: (from: number, to: number) => boolean;
  out: Range<Decoration>[];
  pendingUrls: string[];
}

const HIDE = Decoration.replace({});
const BULLET = Decoration.replace({ widget: new Bullet() });
const line = (cls: string) => Decoration.line({ class: cls });

const hide = (w: Walk, from: number, to: number): void => {
  if (to > from && !w.shown(from)) w.out.push(HIDE.range(from, to));
};
const hideAll = (w: Walk, n: SyntaxNodeRef): void => hide(w, n.from, n.to);
const andSpace = (w: Walk, to: number): number => (w.state.sliceDoc(to, to + 1) === " " ? to + 1 : to);

function eachLine(w: Walk, from: number, to: number, cls: (n: number, first: number, last: number) => string): void {
  const first = w.state.doc.lineAt(from).number;
  const last = w.state.doc.lineAt(to).number;
  for (let n = first; n <= last; n++) w.out.push(line(cls(n, first, last)).range(w.state.doc.line(n).from));
}

function addFavicon(w: Walk, pos: number, href: string): void {
  const fetchIcon = w.options.fetchLinkIcon;
  if (!fetchIcon || !/^https?:\/\//i.test(href) || w.shown(pos)) return;
  const src = cachedFavicon(fetchIcon, href);
  if (typeof src === "string") w.out.push(Decoration.widget({ widget: new FaviconWidget(src), side: -1 }).range(pos));
  else if (src === undefined) w.pendingUrls.push(href);
}

function headerMark(w: Walk, n: SyntaxNodeRef): void {
  const parent = n.node.parent;
  if (!parent?.name.startsWith("ATXHeading")) return;
  if (n.from === parent.from) hide(w, n.from, andSpace(w, n.to));
  else hide(w, n.from - (w.state.sliceDoc(n.from - 1, n.from) === " " ? 1 : 0), n.to);
}

function inlineCode(w: Walk, n: SyntaxNodeRef): void {
  const open = n.node.firstChild;
  const close = n.node.lastChild;
  if (open && close && close.from > open.to)
    w.out.push(Decoration.mark({ class: "cm-md-code" }).range(open.to, close.from));
}

function link(w: Walk, n: SyntaxNodeRef): void {
  const urlNode = n.node.getChild("URL");
  if (!urlNode) return;
  const [open, close] = n.node.getChildren("LinkMark");
  if (!open || !close) return;
  addFavicon(w, n.from, w.state.sliceDoc(urlNode.from, urlNode.to));
  hide(w, open.from, open.to);
  hide(w, close.from, n.to);
}

function autolink(w: Walk, n: SyntaxNodeRef): void {
  const urlNode = n.node.getChild("URL");
  const raw = urlNode
    ? w.state.sliceDoc(urlNode.from, urlNode.to)
    : w.state.sliceDoc(n.from, n.to).replace(/^<|>$/g, "");
  addFavicon(w, n.from, raw);
  for (const m of n.node.getChildren("LinkMark")) hideAll(w, m);
}

function listMark(w: Walk, n: SyntaxNodeRef): void {
  const end = andSpace(w, n.to);
  if (n.node.parent?.parent?.name !== "BulletList" || w.touched(n.from, end)) return;
  w.out.push(BULLET.range(n.from, end));
  const start = w.state.doc.lineAt(n.from).from;
  if (w.state.sliceDoc(start, n.from).trim() === "") w.out.push(line("cm-md-li").range(start));
}

function nested(w: Walk, n: SyntaxNodeRef): void {
  let level = 0;
  for (let p = n.node.parent?.parent?.parent; p; p = p.parent)
    if (p.name === "BulletList" || p.name === "OrderedList") level++;
  const l = w.state.doc.lineAt(n.from);
  if (!level || w.state.sliceDoc(l.from, n.from).trim() !== "") return;
  if (n.from > l.from) w.out.push(HIDE.range(l.from, n.from));
  w.out.push(
    Decoration.line({ class: "cm-md-nest", attributes: { style: `--md-level: ${String(level)}` } }).range(l.from),
  );
}

function taskMarker(w: Walk, n: SyntaxNodeRef): void {
  if (w.shown(n.from)) return;
  const checked = /x/i.test(w.state.sliceDoc(n.from, n.to));
  w.out.push(Decoration.replace({ widget: new Check(checked) }).range(n.from, n.to));
}

function rule(w: Walk, n: SyntaxNodeRef): void {
  if (w.shown(n.from)) return;
  hide(w, n.from, n.to);
  w.out.push(line("cm-md-hr").range(w.state.doc.lineAt(n.from).from));
}

function fence(w: Walk, mark: SyntaxNode | null): void {
  if (mark?.name !== "CodeMark") return;
  const l = w.state.doc.lineAt(mark.from);
  w.out.push(HIDE.range(l.from, l.to), line("cm-md-fence").range(l.from));
}

function fencedCode(w: Walk, n: SyntaxNodeRef): void {
  eachLine(w, n.from, n.to, (i, first, last) =>
    ["cm-md-pre", i === first ? "cm-md-pre-first" : "", i === last ? "cm-md-pre-last" : ""].join(" ").trim(),
  );
  const { doc } = w.state;
  const first = doc.lineAt(n.from);
  const last = doc.lineAt(n.to);
  for (let i = first.number; i <= last.number; i++) if (w.shown(doc.line(i).from)) return;
  fence(w, n.node.firstChild);
  if (last.number > first.number) fence(w, n.node.lastChild);
}

type Handler = (w: Walk, n: SyntaxNodeRef) => void;

const HANDLERS: Partial<Record<string, Handler>> = {
  HeaderMark: headerMark,
  EmphasisMark: hideAll,
  StrikethroughMark: hideAll,
  CodeMark: (w, n) => {
    if (n.node.parent?.name === "InlineCode") hideAll(w, n);
  },
  InlineCode: inlineCode,
  Link: link,
  Image: (w, n) => {
    const p = w.shown(n.from) ? undefined : picture(w.state, n, w.options.resolveImageUrl);
    if (p) w.out.push(p);
  },
  Autolink: autolink,
  Escape: (w, n) => hide(w, n.from, n.from + 1),
  QuoteMark: (w, n) => hide(w, n.from, andSpace(w, n.to)),
  Blockquote: (w, n) => eachLine(w, n.from, n.to, () => "cm-md-quote"),
  ListMark: (w, n) => {
    nested(w, n);
    listMark(w, n);
  },
  TaskMarker: taskMarker,
  HorizontalRule: rule,
  FencedCode: fencedCode,
  CodeBlock: (w, n) => eachLine(w, n.from, n.to, () => "cm-md-pre"),
};

function editedLines(state: EditorState, focused: boolean): Set<number> {
  const lines = new Set<number>();
  if (!focused) return lines;
  for (const r of state.selection.ranges) {
    const last = state.doc.lineAt(r.to).number;
    for (let n = state.doc.lineAt(r.from).number; n <= last; n++) lines.add(n);
  }
  return lines;
}

function editedIn(w: Walk, r: Span): boolean {
  for (let pos = r.from; pos <= r.to; pos = w.state.doc.lineAt(pos).to + 1) if (w.shown(pos)) return true;
  return false;
}

function mergeSpans(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const r of spans.sort((a, b) => a.from - b.from)) {
    const last = merged.at(-1);
    if (last && r.from <= last.to) last.to = Math.max(last.to, r.to);
    else merged.push({ ...r });
  }
  return merged;
}

function collectMathDecorations(w: Walk, htmlRanges: readonly Span[]): { ranges: Span[]; decos: Range<Decoration>[] } {
  if (w.options.math === false) return { ranges: [], decos: [] };
  const ranges: Span[] = [];
  const decos: Range<Decoration>[] = [];
  for (const span of findMathSpans(w.state.doc.toString())) {
    if (editedIn(w, span) || w.touched(span.from, span.to)) continue;
    if (htmlRanges.some((h) => span.from < h.to && span.to > h.from)) continue;
    ranges.push({ from: span.from, to: span.to });
    decos.push(Decoration.replace({ widget: new MathWidget(span.latex, span.display) }).range(span.from, span.to));
  }
  return { ranges, decos };
}

function overlapsReplaced(d: Range<Decoration>, html: readonly Span[], math: readonly Span[]): boolean {
  if (html.some((r) => d.from >= r.from && d.from <= r.to)) return true;
  return math.some((r) => d.from >= r.from && d.to <= r.to && (d.from < d.to || d.from > r.from));
}

function build(
  state: EditorState,
  focused: boolean,
  options: LivePreviewOptions,
): { deco: DecorationSet; pendingUrls: readonly string[] } {
  const lines = editedLines(state, focused);
  const w: Walk = {
    state,
    options,
    shown: (pos) => lines.has(state.doc.lineAt(pos).number),
    touched: (from, to) => focused && state.selection.ranges.some((r) => r.from <= to && r.to >= from),
    out: [],
    pendingUrls: [],
  };
  const html: Span[] = [];
  syntaxTree(state).iterate({
    enter: (n) => {
      if (isHtml(n) && options.renderHtml) {
        if (!editedIn(w, linesOf(state, n))) html.push(linesOf(state, n));
        return false;
      }
      HANDLERS[n.name]?.(w, n);
      return true;
    },
  });
  const renderHtml = options.renderHtml;
  const mergedHtml = renderHtml ? mergeSpans(html) : [];
  const math = collectMathDecorations(w, mergedHtml);
  const kept = w.out.filter((d) => !overlapsReplaced(d, mergedHtml, math.ranges));
  const htmlDecos = renderHtml ? mergedHtml.map((r) => htmlLines(state, r.from, r.to, renderHtml)) : [];
  return { deco: Decoration.set([...kept, ...htmlDecos, ...math.decos], true), pendingUrls: w.pendingUrls };
}

const setFocused = StateEffect.define<boolean>();
const faviconsReady = StateEffect.define<undefined>();

/** Create a CodeMirror 6 live-preview extension with optional HTML, image, favicon, and KaTeX support. */
export function livePreview(options: LivePreviewOptions = {}): Extension {
  const focusedField = StateField.define<boolean>({
    create: () => false,
    update: (on, tr) => tr.effects.reduce((v, e) => (e.is(setFocused) ? e.value : v), on),
  });

  const previewField = StateField.define<{ deco: DecorationSet; pendingUrls: readonly string[] }>({
    create: (state) => build(state, false, options),
    update(prev, tr) {
      const refocused = tr.effects.some((e) => e.is(setFocused) || e.is(faviconsReady));
      const reparsed = syntaxTree(tr.state) !== syntaxTree(tr.startState);
      if (!tr.docChanged && !tr.selection && !refocused && !reparsed) return prev;
      return build(tr.state, tr.state.field(focusedField), options);
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
  });

  const watch = ViewPlugin.fromClass(
    class {
      readonly view: EditorView;
      gone = false;
      constructor(view: EditorView) {
        this.view = view;
        view.dom.addEventListener("focusin", this.changed);
        view.dom.addEventListener("focusout", this.changed);
        this.fetchPending();
      }
      update(): void {
        this.fetchPending();
      }
      fetchPending(): void {
        const fetchIcon = options.fetchLinkIcon;
        if (!fetchIcon) return;
        const urls = this.view.state.field(previewField).pendingUrls;
        for (const url of urls) {
          void loadFavicon(fetchIcon, url).then((icon) => {
            if (!this.gone && icon) this.view.dispatch({ effects: faviconsReady.of(undefined) });
          });
        }
      }
      changed = (): void => {
        queueMicrotask(() => {
          if (this.gone) return;
          const on = this.view.dom.contains(document.activeElement);
          if (on !== this.view.state.field(focusedField)) this.view.dispatch({ effects: setFocused.of(on) });
        });
      };
      destroy(): void {
        this.gone = true;
        this.view.dom.removeEventListener("focusin", this.changed);
        this.view.dom.removeEventListener("focusout", this.changed);
      }
    },
  );

  return [focusedField, previewField, watch];
}
