// Link utilities for CM6 editors and rendered prose: extract dropped/pasted URLs, auto-title
// pasted links as [Title](url), wrap selections on URL paste, and prepend site favicons to links.
import type { EditorView } from "@codemirror/view";

export type FetchLinkTitle = (url: string) => Promise<string | null>;
export type FetchLinkIcon = (url: string) => Promise<string | null>;

/** Escape text for a markdown link's brackets. */
export const linkText = (title: string): string => title.replace(/([[\]\\])/g, "\\$1");

/** The links in a drop or paste: its URI list's, else its plain text when that's one HTTP(S) link. */
export function linksIn(uriList: string, text: string): string[] {
  const listed = uriList
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (listed.length) return listed;
  const t = text.trim();
  return /^https?:\/\/\S+$/i.test(t) ? [t] : [];
}

/** Where the bare link is now: of its copies not already a link's target, the nearest to `near`. */
function bareAt(doc: string, url: string, near: number): number {
  let best = -1;
  for (let i = doc.indexOf(url); i >= 0; i = doc.indexOf(url, i + 1)) {
    const target = doc.slice(Math.max(0, i - 2), i) === "](";
    if (!target && (best < 0 || Math.abs(i - near) < Math.abs(best - near))) best = i;
  }
  return best;
}

/** Once its title arrives, the bare link written at `from` becomes `[Title](url)` if still untouched. */
export function titleLater(view: EditorView, from: number, url: string, fetchTitle: FetchLinkTitle): void {
  void fetchTitle(url)
    .catch(() => null)
    .then((title) => {
      if (!title || !view.dom.isConnected) return;
      const at = bareAt(view.state.doc.toString(), url, from);
      if (at >= 0)
        view.dispatch({ changes: { from: at, to: at + url.length, insert: `[${linkText(title)}](${url})` } });
    });
}

/** Paste handler for URLs: wraps selected text as `[selected](url)`, or inserts and titles later. */
export function createLinkPasteHandler(fetchTitle?: FetchLinkTitle): (e: ClipboardEvent, view: EditorView) => boolean {
  return (e, view) => {
    const [url, ...more] = linksIn("", e.clipboardData?.getData("text/plain") ?? "");
    if (!url || more.length) return false;
    e.preventDefault();
    const { from, to } = view.state.selection.main;
    if (from !== to) {
      const insert = `[${view.state.doc.sliceString(from, to)}](${url})`;
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length } });
      return true;
    }
    view.dispatch({ changes: { from, insert: url }, selection: { anchor: from + url.length } });
    if (fetchTitle) titleLater(view, from, url, fetchTitle);
    return true;
  };
}

/** Create an applicator that prepends cached per-host favicons to `a[href^="http"]` elements. */
export function createLinkIconApplicator(fetchIcon: FetchLinkIcon): (el: HTMLElement) => void {
  const asked = new Map<string, Promise<string | null>>();

  function iconOf(href: string): Promise<string | null> {
    let host: string;
    try {
      host = new URL(href).host;
    } catch {
      return Promise.resolve(null);
    }
    let p = asked.get(host);
    if (!p) {
      p = fetchIcon(href).catch(() => null);
      asked.set(host, p);
    }
    return p;
  }

  return (el: HTMLElement): void => {
    for (const a of el.querySelectorAll<HTMLAnchorElement>('a[href^="http"]')) {
      if (a.querySelector(".link-icon")) continue;
      void iconOf(a.href).then((src) => {
        if (!src || !a.isConnected || a.querySelector(".link-icon")) return;
        const img = document.createElement("img");
        img.className = "link-icon";
        img.alt = "";
        img.src = src;
        a.prepend(img);
      });
    }
  };
}
