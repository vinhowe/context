// Links written into an editor become [Title](url) once their page's title arrives (main fetches
// it, links.ts), as Obsidian's Auto Link Title does: pasted (⌘V) or dropped.
import { sidebar } from "$lib/ipc";
import { createLinkPasteHandler, titleLater as applyTitleLater } from "@context/editor";
import type { EditorView } from "@codemirror/view";

const fetchTitle = (url: string) => sidebar.linkTitle(url);

/** Once its title arrives, the link written at `from` becomes [Title](url), if it's still there. */
export function titleLater(view: EditorView, from: number, url: string): void {
  applyTitleLater(view, from, url, fetchTitle);
}

/** ⌘V of a link: over selected text, it wraps it; else it goes in and its title follows. */
export const pasteLink = createLinkPasteHandler(fetchTitle);
