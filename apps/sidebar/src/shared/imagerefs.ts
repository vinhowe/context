// Pictures in an entry's text, pasted or dropped where you're writing (as Obsidian does): the
// reference is plain markdown, `![](asset:<sha>.<ext>)`, the picture stored by its content as
// screenshots are, so it sits in the words where it was put, moves and goes with them (an edit, an
// undo), and is shown wherever the text is. No fact of its own: the picture travels with the
// create or edit whose text names it (main/sync-assets.ts).
import type { Attachment } from "./events";

const REF = /!\[[^\]\n]*\]\(asset:([a-f0-9]{64})\.([a-z0-9]{1,8})\)/g;

/** A picture's reference, to write. */
export const imageRef = (a: { sha: string; ext: string }): string => `![](asset:${a.sha}.${a.ext})`;

/** The pictures a text names, each once, in order. */
export function imagesIn(text: string): Attachment[] {
  const seen = new Set<string>();
  return [...text.matchAll(REF)].flatMap((m): Attachment[] => {
    const sha = m[1] ?? "";
    const ext = m[2] ?? "";
    if (seen.has(sha)) return [];
    seen.add(sha);
    return [{ kind: "image", sha, ext }];
  });
}

/** The text without its pictures' references. */
export const withoutImages = (text: string): string => text.replace(REF, "");
