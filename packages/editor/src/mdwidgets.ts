// Live-preview widgets and favicon cache used by mdlive.ts: rendered HTML blocks, inline images,
// KaTeX math expressions, and site favicons before web links.
import type { EditorState, Range } from "@codemirror/state";
import { Decoration, type EditorView, WidgetType } from "@codemirror/view";
import type { SyntaxNodeRef } from "@lezer/common";
import type { FetchLinkIcon } from "./links.ts";
import { renderKatex } from "./math.ts";

class HtmlWidget extends WidgetType {
  readonly source: string;
  readonly renderHtml: (source: string) => string;
  constructor(source: string, renderHtml: (source: string) => string) {
    super();
    this.source = source;
    this.renderHtml = renderHtml;
  }
  override eq(other: HtmlWidget): boolean {
    return other.source === this.source && other.renderHtml === this.renderHtml;
  }
  override toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "prose-entry cm-md-html";
    el.innerHTML = this.renderHtml(this.source);
    return el;
  }
}

const HTML_NODES = new Set(["HTMLBlock", "HTMLTag", "CommentBlock", "Comment"]);

export const isHtml = (n: SyntaxNodeRef): boolean => HTML_NODES.has(n.name);

export function linesOf(state: EditorState, n: SyntaxNodeRef): { from: number; to: number } {
  return { from: state.doc.lineAt(n.from).from, to: state.doc.lineAt(n.to).to };
}

export const htmlLines = (
  state: EditorState,
  from: number,
  to: number,
  renderHtml: (source: string) => string,
): Range<Decoration> =>
  Decoration.replace({ widget: new HtmlWidget(state.sliceDoc(from, to), renderHtml) }).range(from, to);

class PictureWidget extends WidgetType {
  readonly src: string;
  constructor(src: string) {
    super();
    this.src = src;
  }
  override eq(other: PictureWidget): boolean {
    return other.src === this.src;
  }
  override toDOM(): HTMLElement {
    const img = document.createElement("img");
    img.src = this.src;
    img.alt = "";
    img.className = "cm-md-picture";
    return img;
  }
}

const defaultImageUrl = (address: string): string | undefined => (/^https?:\/\//.test(address) ? address : undefined);

export function picture(
  state: EditorState,
  n: SyntaxNodeRef,
  resolveImageUrl: (address: string) => string | undefined = defaultImageUrl,
): Range<Decoration> | undefined {
  const url = n.node.getChild("URL");
  const address = url ? state.sliceDoc(url.from, url.to) : "";
  const src = resolveImageUrl(address);
  return src ? Decoration.replace({ widget: new PictureWidget(src) }).range(n.from, n.to) : undefined;
}

export interface MathWidgetOptions {
  readonly latex: string;
  readonly display: boolean;
  readonly caretTarget: number | null;
  readonly isPreview?: boolean | undefined;
}

function mathClassName(display: boolean, isPreview: boolean): string {
  if (isPreview) return display ? "cm-md-math-preview" : "cm-md-math-preview-inline";
  return display ? "cm-md-math-block" : "cm-md-math";
}

export class MathWidget extends WidgetType {
  readonly latex: string;
  readonly display: boolean;
  readonly caretTarget: number | null;
  readonly isPreview: boolean;
  constructor(opts: MathWidgetOptions) {
    super();
    this.latex = opts.latex;
    this.display = opts.display;
    this.caretTarget = opts.caretTarget;
    this.isPreview = opts.isPreview ?? false;
  }
  override eq(other: MathWidget): boolean {
    return (
      other.latex === this.latex &&
      other.display === this.display &&
      other.caretTarget === this.caretTarget &&
      other.isPreview === this.isPreview
    );
  }
  override toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.display ? "div" : "span");
    el.className = mathClassName(this.display, this.isPreview);
    el.dataset.liveMath = this.display ? "display" : "inline";
    if (this.isPreview) el.dataset.liveMathPreview = "true";
    el.innerHTML = renderKatex(this.latex, this.display);
    if (!this.isPreview && this.caretTarget !== null) {
      el.style.cursor = "text";
      const target = this.caretTarget;
      el.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const clamped = Math.min(target, view.state.doc.length);
        view.dispatch({ selection: { anchor: clamped } });
        view.focus();
      });
    }
    return el;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

export class FaviconWidget extends WidgetType {
  readonly src: string;
  constructor(src: string) {
    super();
    this.src = src;
  }
  override eq(other: FaviconWidget): boolean {
    return other.src === this.src;
  }
  override toDOM(): HTMLElement {
    const img = document.createElement("img");
    img.className = "cm-md-favicon";
    img.alt = "";
    img.src = this.src;
    return img;
  }
}

interface FaviconCache {
  readonly resolved: Map<string, string | null>;
  readonly pending: Map<string, Promise<string | null>>;
}

const faviconCaches = new WeakMap<FetchLinkIcon, FaviconCache>();

function cacheFor(fetchIcon: FetchLinkIcon): FaviconCache {
  let cache = faviconCaches.get(fetchIcon);
  if (!cache) {
    cache = { resolved: new Map(), pending: new Map() };
    faviconCaches.set(fetchIcon, cache);
  }
  return cache;
}

function hostOf(href: string): string | null {
  try {
    return new URL(href).host || null;
  } catch {
    return null;
  }
}

/** Synchronously read a cached favicon for `href`'s host (`undefined` when not yet fetched). */
export function cachedFavicon(fetchIcon: FetchLinkIcon, href: string): string | null | undefined {
  const host = hostOf(href);
  if (!host) return null;
  return cacheFor(fetchIcon).resolved.get(host);
}

/** Fetch a favicon once per host and cache the resolved result (data URL or null). */
export function loadFavicon(fetchIcon: FetchLinkIcon, href: string): Promise<string | null> {
  const host = hostOf(href);
  if (!host) return Promise.resolve(null);
  const cache = cacheFor(fetchIcon);
  if (cache.resolved.has(host)) return Promise.resolve(cache.resolved.get(host) ?? null);
  let req = cache.pending.get(host);
  if (!req) {
    req = fetchIcon(href)
      .catch(() => null)
      .then((icon) => {
        cache.resolved.set(host, icon);
        cache.pending.delete(host);
        return icon;
      });
    cache.pending.set(host, req);
  }
  return req;
}
