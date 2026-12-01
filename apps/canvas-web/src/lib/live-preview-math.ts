import { type EditorView, WidgetType } from "@codemirror/view";
import type { MathLayout } from "#lib/wasm/bridge";

export type LayoutMathFn = (latex: string, displayMode: boolean) => MathLayout | null;

function appendMathRuns(box: HTMLElement, laid: MathLayout, zoom: number): void {
  for (const rule of laid.rules) {
    const el = document.createElement("span");
    el.className = "pointer-events-none absolute bg-foreground/80";
    el.style.left = `${rule.x * zoom}px`;
    el.style.top = `${rule.y * zoom}px`;
    el.style.width = `${rule.width * zoom}px`;
    el.style.height = `${Math.max(1, rule.thickness * zoom)}px`;
    box.append(el);
  }
  for (const run of laid.runs) {
    const span = document.createElement("span");
    const fontClass = laid.is_fallback
      ? "font-mono text-destructive"
      : run.is_mono
        ? "font-mono text-foreground"
        : "font-prose text-foreground";
    span.className = `pointer-events-none absolute whitespace-pre leading-none ${fontClass}${run.italic ? " italic" : ""}`;
    span.style.left = `${run.x * zoom}px`;
    span.style.top = `${run.y * zoom}px`;
    span.style.fontSize = `${run.font_size * zoom}px`;
    span.textContent = run.text;
    box.append(span);
  }
}

/** Render a Rust `MathLayout` into crisp zoom-scaled DOM matching GPU canvas card math. */
function renderMathDom(laid: MathLayout, zoom: number, display: boolean): HTMLElement {
  const box = document.createElement("span");
  box.className = laid.is_fallback
    ? "relative inline-block rounded border border-destructive/40 bg-destructive/10 align-baseline"
    : "relative inline-block align-baseline";
  box.style.width = `${laid.width * zoom}px`;
  box.style.height = `${laid.height * zoom}px`;
  if (!display) {
    const descentPx = (laid.height - laid.baseline) * zoom;
    box.style.verticalAlign = `${-descentPx}px`;
  }
  appendMathRuns(box, laid, zoom);

  if (!display) return box;

  const wrapper = document.createElement("div");
  wrapper.className = "my-1.5 flex w-full justify-center select-none";
  wrapper.append(box);
  return wrapper;
}

export class LiveMathWidget extends WidgetType {
  readonly latex: string;
  readonly display: boolean;
  readonly zoom: number;
  readonly layoutMath: LayoutMathFn;
  readonly caretTarget: number | null;
  readonly isPreview: boolean;

  constructor(opts: {
    latex: string;
    display: boolean;
    zoom: number;
    layoutMath: LayoutMathFn;
    caretTarget: number | null;
    isPreview?: boolean;
  }) {
    super();
    this.latex = opts.latex;
    this.display = opts.display;
    this.zoom = opts.zoom;
    this.layoutMath = opts.layoutMath;
    this.caretTarget = opts.caretTarget;
    this.isPreview = opts.isPreview ?? false;
  }

  override eq(other: LiveMathWidget): boolean {
    return (
      other.latex === this.latex &&
      other.display === this.display &&
      Math.abs(other.zoom - this.zoom) < 0.005 &&
      other.isPreview === this.isPreview
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const laid = this.layoutMath(this.latex, this.display);
    if (!laid) {
      const fallback = document.createElement("span");
      fallback.className = "font-mono text-destructive";
      fallback.textContent = this.latex;
      return fallback;
    }
    const dom = renderMathDom(laid, this.zoom, this.display);
    dom.dataset.liveMath = this.display ? "display" : "inline";
    if (this.isPreview) {
      dom.classList.add("rounded-md", "bg-muted/40", "py-1");
    } else if (this.caretTarget !== null) {
      dom.style.cursor = "text";
      const target = this.caretTarget;
      dom.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const clamped = Math.min(target, view.state.doc.length);
        view.dispatch({ selection: { anchor: clamped } });
        view.focus();
      });
    }
    return dom;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}
