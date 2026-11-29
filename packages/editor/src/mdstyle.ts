// How markdown looks while being edited in live preview: mirrors rendered prose styling so
// starting to edit barely changes how text looks. Markup the cursor is near shows, quieter than
// the text; the rest is hidden.
import { HighlightStyle } from "@codemirror/language";
import { EditorView, WidgetType } from "@codemirror/view";
import { tags } from "@lezer/highlight";

const MONO = 'ui-monospace, "SF Mono", Menlo, monospace';
const MUTED = "var(--color-muted-foreground)";
/** An indent guide's colour: faint, as Obsidian's are. */
const GUIDE = "color-mix(in oklab, var(--color-muted-foreground) 30%, transparent)";
const UNDERLINE = {
  textDecoration: "underline",
  textUnderlineOffset: "2px",
  textDecorationColor: "color-mix(in oklab, currentColor 40%, transparent)",
};

/** The text's own styles, from the syntax tree's tags (on lines being edited too). */
export const markdownHighlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "600" },
  { tag: tags.strong, fontWeight: "bold" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: [tags.link, tags.url], ...UNDERLINE },
  { tag: tags.monospace, fontFamily: MONO, fontSize: "0.92em" },
  { tag: tags.quote, color: MUTED },
  // markup that shows: # ** _ ` > - [ ]( ), a code block's language, a link's title
  { tag: [tags.processingInstruction, tags.labelName, tags.string, tags.contentSeparator, tags.atom], color: MUTED },
]);

/** Classes the live preview puts on lines, spans, and widgets. */
export const markdownTheme = EditorView.theme({
  // Mirror rendered HTML prose wrapping: CM6's default `break-spaces` counts trailing spaces at
  // wrap boundaries against line width, causing earlier wraps than `white-space: normal`.
  ".cm-lineWrapping": { whiteSpace: "pre-wrap", wordBreak: "normal" },
  ".cm-md-code": {
    backgroundColor: "var(--color-muted)",
    borderRadius: "var(--radius-sm)",
    padding: "0 3px",
  },
  ".cm-line.cm-md-pre": {
    fontFamily: MONO,
    fontSize: "0.92em",
    lineHeight: "1.45",
    backgroundColor: "var(--color-muted)",
    padding: "0 7px",
  },
  ".cm-line.cm-md-pre-first": {
    borderTopLeftRadius: "var(--radius-control)",
    borderTopRightRadius: "var(--radius-control)",
  },
  ".cm-line.cm-md-pre-last": {
    borderBottomLeftRadius: "var(--radius-control)",
    borderBottomRightRadius: "var(--radius-control)",
  },
  // A code block's fence, hidden: a strip of the block's background, as a rendered block's padding.
  ".cm-line.cm-md-fence": { fontSize: "0", lineHeight: "5px" },
  ".cm-line.cm-md-quote": { borderLeft: "2px solid var(--color-border)", paddingLeft: "8px", color: MUTED },
  // A bullet's line hangs: wrapped lines start under the text, not under the bullet.
  ".cm-line.cm-md-li": { paddingLeft: "1.15em", textIndent: "-1.15em" },
  ".cm-line.cm-md-hr": {
    background: "linear-gradient(var(--color-border), var(--color-border)) center / 100% 1px no-repeat",
  },
  // A nested item's line, set in by its depth, with faint indent guides down from parent bullets.
  ".cm-line.cm-md-nest": {
    paddingLeft: "calc(var(--md-level) * 1.6em)",
    backgroundImage: `repeating-linear-gradient(to right, ${GUIDE} 0 1px, transparent 1px 1.6em)`,
    backgroundSize: "calc(var(--md-level) * 1.6em) 100%",
    backgroundPosition: "0.47em 0",
    backgroundRepeat: "no-repeat",
  },
  ".cm-line.cm-md-nest.cm-md-li": { paddingLeft: "calc(1.15em + var(--md-level) * 1.6em)" },
  ".cm-md-bullet": { display: "inline-block", width: "1.15em", textIndent: "0" },
  ".cm-md-bullet::before": {
    content: '""',
    display: "inline-block",
    width: "0.34em",
    height: "0.34em",
    marginLeft: "0.3em",
    verticalAlign: "0.2em",
    borderRadius: "50%",
    backgroundColor: MUTED,
  },
  ".cm-md-check": { margin: "0 4px 0 0", verticalAlign: "-1px" },
  ".cm-md-picture": {
    display: "inline-block",
    maxWidth: "100%",
    maxHeight: "15rem",
    margin: "2px 0",
    border: "1px solid var(--color-border)",
    borderRadius: "var(--radius-control)",
    objectFit: "contain",
    verticalAlign: "top",
  },
  ".cm-md-html": { display: "inline-block", width: "100%", verticalAlign: "top" },
  ".cm-md-math": { display: "inline-block", verticalAlign: "baseline" },
  ".cm-md-math-src": {
    fontFamily: MONO,
    fontSize: "0.92em",
    backgroundColor: "color-mix(in oklab, var(--color-muted) 75%, transparent)",
    borderRadius: "var(--radius-sm)",
    padding: "0 2px",
  },
  ".cm-md-math-block": {
    display: "block",
    width: "100%",
    textAlign: "center",
    padding: "0.25em 0",
    overflowX: "auto",
  },
  ".cm-md-math-preview": {
    display: "flex",
    justifyContent: "center",
    alignItems: "center",
    width: "100%",
    margin: "4px 0 2px",
    padding: "6px 10px",
    borderRadius: "var(--radius-control)",
    border: "1px solid var(--color-border)",
    backgroundColor: "color-mix(in oklab, var(--color-muted) 55%, transparent)",
    overflowX: "auto",
    userSelect: "none",
  },
  ".cm-md-math-preview-inline": {
    display: "inline-flex",
    alignItems: "baseline",
    marginLeft: "5px",
    padding: "0 5px",
    borderRadius: "var(--radius-sm)",
    border: "1px solid var(--color-border)",
    background: "color-mix(in oklab, var(--color-muted) 65%, transparent)",
    verticalAlign: "baseline",
    userSelect: "none",
  },
  ".cm-md-math .katex, .cm-md-math-block .katex, .cm-md-math-preview .katex, .cm-md-math-preview-inline .katex": {
    fontSizeAdjust: "none",
  },
  ".cm-md-math .katex *, .cm-md-math-block .katex *, .cm-md-math-preview .katex *, .cm-md-math-preview-inline .katex *":
    {
      borderColor: "currentColor",
    },
  ".cm-md-favicon": {
    display: "inline-block",
    width: "13px",
    height: "13px",
    marginRight: "4px",
    verticalAlign: "-2px",
    borderRadius: "2px",
  },
});

/** A list item's - or *, drawn as a disc (no character: a dot made of CSS). */
export class Bullet extends WidgetType {
  override eq(): boolean {
    return true;
  }
  override toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-md-bullet";
    return el;
  }
}

/** A task's [ ] or [x], drawn as a read-only checkbox. */
export class Check extends WidgetType {
  readonly checked: boolean;
  constructor(checked: boolean) {
    super();
    this.checked = checked;
  }
  override eq(other: Check): boolean {
    return other.checked === this.checked;
  }
  override toDOM(): HTMLElement {
    const el = document.createElement("input");
    el.type = "checkbox";
    el.disabled = true;
    el.checked = this.checked;
    el.className = "cm-md-check";
    return el;
  }
}
