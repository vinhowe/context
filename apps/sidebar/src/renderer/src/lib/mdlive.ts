// Live preview, as Obsidian does it: markdown's markup (# ** _ ` > - [ ](url) and code fences)
// is hidden except on the lines the cursor or the selection is on, so you read the entry as it
// will show and edit it as written. Only decorations: the text itself is never changed. The
// cursor's lines show as written (a bullet aside: it stays drawn unless the caret is at it), so the
// cursor is never inside anything hidden, and vim's motions (w, e, $, f…) act there on exactly
// what's on screen. HTML renders, a whole line at a time, off the cursor's lines (mdhtml.ts), and
// a picture's reference is the picture (mdimage.ts). With
// the keyboard elsewhere (another row, the outline), nothing is shown as written.
import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from "@codemirror/view";
import type { SyntaxNode, SyntaxNodeRef } from "@lezer/common";
import { htmlLines, isHtml, linesOf } from "./mdhtml";
import { picture } from "./mdimage";
import { Bullet, Check } from "./mdstyle";

/** What a node's handler has to work with. */
interface Walk {
  state: EditorState;
  /** Is the line at pos being edited (shown as written)? */
  shown: (pos: number) => boolean;
  /** Does the caret (or the selection) touch from..to? */
  touched: (from: number, to: number) => boolean;
  out: Range<Decoration>[];
}

const HIDE = Decoration.replace({});
const BULLET = Decoration.replace({ widget: new Bullet() });
const line = (cls: string) => Decoration.line({ class: cls });

const hide = (w: Walk, from: number, to: number): void => {
  if (to > from && !w.shown(from)) w.out.push(HIDE.range(from, to));
};
const hideAll = (w: Walk, n: SyntaxNodeRef): void => {
  hide(w, n.from, n.to);
};
/** Where a mark ends, with the one space after it (# Title, > quote). */
const andSpace = (w: Walk, to: number): number => (w.state.sliceDoc(to, to + 1) === " " ? to + 1 : to);

/** The lines from..to, each given a class. */
function eachLine(w: Walk, from: number, to: number, cls: (n: number, first: number, last: number) => string): void {
  const first = w.state.doc.lineAt(from).number;
  const last = w.state.doc.lineAt(to).number;
  for (let n = first; n <= last; n++) w.out.push(line(cls(n, first, last)).range(w.state.doc.line(n).from));
}

function headerMark(w: Walk, n: SyntaxNodeRef): void {
  const parent = n.node.parent;
  if (!parent?.name.startsWith("ATXHeading")) return; // (a Setext heading's underline stays)
  if (n.from === parent.from) hide(w, n.from, andSpace(w, n.to));
  else hide(w, n.from - (w.state.sliceDoc(n.from - 1, n.from) === " " ? 1 : 0), n.to); // closing #s
}

/** An inline code span's background sits on its text, not on its backticks. */
function inlineCode(w: Walk, n: SyntaxNodeRef): void {
  const open = n.node.firstChild;
  const close = n.node.lastChild;
  if (open && close && close.from > open.to)
    w.out.push(Decoration.mark({ class: "cm-md-code" }).range(open.to, close.from));
}

/** [text](url): the brackets, the url and its title hidden, the text left. A link without a url
 *  ([text] alone, a reference) isn't a link where entries are shown, so it's left as written. */
function link(w: Walk, n: SyntaxNodeRef): void {
  if (!n.node.getChild("URL")) return;
  const marks = n.node.getChildren("LinkMark");
  const [open, close] = marks;
  if (!open || !close) return;
  hide(w, open.from, open.to);
  hide(w, close.from, n.to);
}

/** A bullet stays drawn on the line being edited too, as in Obsidian, unless the caret is at it:
 *  then it's the - as written. */
function listMark(w: Walk, n: SyntaxNodeRef): void {
  const end = andSpace(w, n.to);
  if (n.node.parent?.parent?.name !== "BulletList" || w.touched(n.from, end)) return;
  w.out.push(BULLET.range(n.from, end));
  const start = w.state.doc.lineAt(n.from).from;
  if (w.state.sliceDoc(start, n.from).trim() === "") w.out.push(line("cm-md-li").range(start));
}

/** A nested list item's line, as Obsidian shows one: its leading spaces hidden (in proportional
 *  type a space is a sliver, so a level barely moved), the line set in by its depth instead
 *  (mdstyle.ts: .cm-md-nest), on every line, the cursor's too. The spaces stay in the text. */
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

/** A fence line (``` and its language), hidden: the line itself becomes a thin strip. */
function fence(w: Walk, mark: SyntaxNode | null): void {
  if (mark?.name !== "CodeMark") return; // (an unclosed block ends in code)
  const l = w.state.doc.lineAt(mark.from);
  w.out.push(HIDE.range(l.from, l.to), line("cm-md-fence").range(l.from));
}

/** A fenced code block shows as a block; its fences show while the cursor is anywhere in it. */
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
    const p = w.shown(n.from) ? undefined : picture(w.state, n);
    if (p) w.out.push(p);
  },
  Autolink: (w, n) => {
    for (const m of n.node.getChildren("LinkMark")) hideAll(w, m);
  },
  Escape: (w, n) => {
    hide(w, n.from, n.from + 1);
  },
  QuoteMark: (w, n) => {
    hide(w, n.from, andSpace(w, n.to));
  },
  Blockquote: (w, n) => {
    eachLine(w, n.from, n.to, () => "cm-md-quote");
  },
  ListMark: (w, n) => {
    nested(w, n);
    listMark(w, n);
  },
  TaskMarker: taskMarker,
  HorizontalRule: rule,
  FencedCode: fencedCode,
  CodeBlock: (w, n) => {
    eachLine(w, n.from, n.to, () => "cm-md-pre");
  },
};

/** The lines the cursor and the selection are on (none while the keyboard is elsewhere). */
function editedLines(state: EditorState, focused: boolean): Set<number> {
  const lines = new Set<number>();
  if (!focused) return lines;
  for (const r of state.selection.ranges) {
    const last = state.doc.lineAt(r.to).number;
    for (let n = state.doc.lineAt(r.from).number; n <= last; n++) lines.add(n);
  }
  return lines;
}

function build(state: EditorState, focused: boolean): DecorationSet {
  const lines = editedLines(state, focused);
  const w: Walk = {
    state,
    shown: (pos) => lines.has(state.doc.lineAt(pos).number),
    touched: (from, to) => focused && state.selection.ranges.some((r) => r.from <= to && r.to >= from),
    out: [],
  };
  const html: { from: number; to: number }[] = [];
  syntaxTree(state).iterate({
    enter: (n) => {
      if (!isHtml(n)) HANDLERS[n.name]?.(w, n);
      else if (!editedIn(w, linesOf(state, n))) html.push(linesOf(state, n));
      return !isHtml(n);
    },
  });
  return Decoration.set(withHtml(state, w.out, html), true);
}

/** Is any of these lines being edited? */
function editedIn(w: Walk, r: { from: number; to: number }): boolean {
  for (let pos = r.from; pos <= r.to; pos = w.state.doc.lineAt(pos).to + 1) if (w.shown(pos)) return true;
  return false;
}

/** The HTML's lines rendered (each stretch once), and nothing else drawn inside them. */
function withHtml(state: EditorState, out: Range<Decoration>[], html: { from: number; to: number }[]) {
  const merged: { from: number; to: number }[] = [];
  for (const r of html.sort((a, b) => a.from - b.from)) {
    const last = merged.at(-1);
    if (last && r.from <= last.to) last.to = Math.max(last.to, r.to);
    else merged.push({ ...r });
  }
  const inside = (pos: number) => merged.some((r) => pos >= r.from && pos <= r.to);
  return [...out.filter((d) => !inside(d.from)), ...merged.map((r) => htmlLines(state, r.from, r.to))];
}

const setFocused = StateEffect.define<boolean>();

const focusedField = StateField.define<boolean>({
  create: () => false,
  update: (on, tr) => tr.effects.reduce((v, e) => (e.is(setFocused) ? e.value : v), on),
});

const previewField = StateField.define<DecorationSet>({
  create: (state) => build(state, false),
  update(deco, tr) {
    const refocused = tr.effects.some((e) => e.is(setFocused));
    const reparsed = syntaxTree(tr.state) !== syntaxTree(tr.startState);
    if (!tr.docChanged && !tr.selection && !refocused && !reparsed) return deco;
    return build(tr.state, tr.state.field(focusedField));
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Whether the keyboard is in the editor: its text, or its own : line (vim's panel), which
 *  shouldn't hide the line being edited while a command is typed. */
const focusWatch = ViewPlugin.fromClass(
  class {
    gone = false;
    constructor(readonly view: EditorView) {
      view.dom.addEventListener("focusin", this.changed);
      view.dom.addEventListener("focusout", this.changed);
    }
    changed = (): void => {
      // After the event: where the focus went is known by then.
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

export const livePreview: Extension = [focusedField, previewField, focusWatch];
