/**
 * CodeMirror 6 live-preview extension for `#ctx-xxxxxx` issue references:
 * renders untouched tokens as crisp interactive status pills, and reveals raw `#ctx-xxxxxx`
 * whenever the cursor touches the token or the user clicks the pill.
 */
import { StateEffect, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";

import { findIssueRefSpans, formatIssueRefTooltip, type IssueRefMeta } from "./issueRefs";

/** Dispatch to refresh rendered `#i-xxxxxx` pills after issue store metadata updates. */
export const refreshIssueRefs = StateEffect.define<undefined>();

export interface IssueRefLiveOptions {
  readonly resolveIssue: (id: string) => IssueRefMeta | undefined;
  readonly onNavigate?: ((id: string) => void) | undefined;
}

const SRC_MARK = Decoration.mark({ class: "cm-issue-ref-src" });

class IssueRefWidget extends WidgetType {
  readonly id: string;
  readonly status: string;
  readonly tooltip: string;
  readonly caretTarget: number;
  readonly onNavigate: ((id: string) => void) | undefined;

  constructor(opts: {
    readonly id: string;
    readonly status: string;
    readonly tooltip: string;
    readonly caretTarget: number;
    readonly onNavigate?: ((id: string) => void) | undefined;
  }) {
    super();
    this.id = opts.id;
    this.status = opts.status;
    this.tooltip = opts.tooltip;
    this.caretTarget = opts.caretTarget;
    this.onNavigate = opts.onNavigate;
  }

  override eq(other: IssueRefWidget): boolean {
    return (
      other.id === this.id &&
      other.status === this.status &&
      other.tooltip === this.tooltip &&
      other.caretTarget === this.caretTarget
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "cm-issue-ref";
    chip.dataset.issueRef = this.id;
    chip.dataset.issueStatus = this.status;
    chip.title = this.tooltip;

    const dot = document.createElement("span");
    dot.className = "cm-issue-ref-dot";
    dot.setAttribute("aria-hidden", "true");

    const label = document.createElement("span");
    label.className = "cm-issue-ref-id";
    label.textContent = `#${this.id}`;

    chip.append(dot, label);
    chip.addEventListener("mousedown", (event) => {
      event.preventDefault();
      if ((event.metaKey || event.ctrlKey) && this.onNavigate) {
        this.onNavigate(this.id);
        return;
      }
      const pos = Math.min(this.caretTarget, view.state.doc.length);
      view.dispatch({ selection: { anchor: pos } });
      view.focus();
    });
    return chip;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

function isTouched(view: EditorView, from: number, to: number): boolean {
  if (!view.hasFocus) return false;
  return view.state.selection.ranges.some((range) => range.from <= to && range.to >= from);
}

function buildIssueRefDecorations(view: EditorView, options: IssueRefLiveOptions): DecorationSet {
  const text = view.state.doc.toString();
  const spans = findIssueRefSpans(text);
  if (spans.length === 0) return Decoration.none;
  const out: Range<Decoration>[] = [];
  for (const span of spans) {
    if (isTouched(view, span.from, span.to)) {
      out.push(SRC_MARK.range(span.from, span.to));
      continue;
    }
    const issue = options.resolveIssue(span.id);
    const widget = new IssueRefWidget({
      id: span.id,
      status: issue?.status ?? "unknown",
      tooltip: formatIssueRefTooltip(span.id, issue),
      caretTarget: span.from + 1,
      onNavigate: options.onNavigate,
    });
    out.push(Decoration.replace({ widget }).range(span.from, span.to));
  }
  return Decoration.set(out, true);
}

const issueRefTheme = EditorView.baseTheme({
  ".cm-issue-ref": {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.3rem",
    padding: "0 0.35rem",
    borderRadius: "var(--radius-sm, 4px)",
    border: "1px solid var(--color-border)",
    backgroundColor: "color-mix(in oklab, var(--color-muted) 75%, transparent)",
    color: "var(--color-foreground)",
    fontFamily: "var(--font-sans)",
    fontSize: "0.92em",
    lineHeight: "1.35",
    verticalAlign: "baseline",
    cursor: "pointer",
    userSelect: "none",
  },
  ".cm-issue-ref:hover": {
    backgroundColor: "var(--color-accent)",
  },
  ".cm-issue-ref-id": {
    fontWeight: "500",
  },
  ".cm-issue-ref-dot": {
    width: "0.4rem",
    height: "0.4rem",
    borderRadius: "9999px",
    flexShrink: "0",
    backgroundColor: "var(--color-muted-foreground)",
  },
  ".cm-issue-ref[data-issue-status='in_progress'] .cm-issue-ref-dot": {
    backgroundColor: "oklch(0.62 0.16 235)",
  },
  ".cm-issue-ref[data-issue-status='verify'] .cm-issue-ref-dot": {
    backgroundColor: "oklch(0.72 0.16 75)",
  },
  ".cm-issue-ref[data-issue-status='closed'] .cm-issue-ref-dot": {
    backgroundColor: "oklch(0.64 0.16 155)",
  },
  ".cm-issue-ref[data-issue-status='open'] .cm-issue-ref-dot": {
    backgroundColor: "var(--color-foreground)",
  },
  ".cm-issue-ref[data-issue-status='unknown']": {
    opacity: "0.75",
  },
  ".cm-issue-ref-src": {
    backgroundColor: "color-mix(in oklab, var(--color-muted) 80%, transparent)",
    borderRadius: "var(--radius-sm, 4px)",
    padding: "0 2px",
  },
});

/** Create a CM6 extension that renders off-cursor `#i-xxxxxx` tokens as inline status pills. */
export function createIssueRefLiveExtension(options: IssueRefLiveOptions): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildIssueRefDecorations(view, options);
      }
      update(update: ViewUpdate): void {
        const refreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshIssueRefs)));
        if (update.docChanged || update.selectionSet || update.focusChanged || refreshed) {
          this.decorations = buildIssueRefDecorations(update.view, options);
        }
      }
    },
    { decorations: (p) => p.decorations },
  );
  return [plugin, issueRefTheme];
}
