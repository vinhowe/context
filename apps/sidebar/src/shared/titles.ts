// An entry's name and its document (docs/outliner.md). Its name is the one said (`title`; a day's,
// week's or month's thread has its period's), or, wherever a short label is needed, its first
// non-empty line. Its document is its text: all of it, unless its name is its first line (as the
// phone still shows names), which then stays out of the document and is kept as it's edited.
import type { Draft } from "./events";
import { imagesIn, withoutImages } from "./imagerefs";
import type { Entry } from "./model";

const lineOf = (l: string): string => l.replace(/^#+\s*/, "").trim();
const firstLine = (text: string): string => text.split("\n").find((l) => l.trim() !== "") ?? "";

/** Explicit H1 title on the first non-empty line (`# Title`): the in-text syntax for naming an
 *  entry as a thread. `##` subheadings and `#tag` references are not titles. */
export function headingTitle(text: string): string | null {
  const m = firstLine(text).match(/^#[ \t]+(.*\S)[ \t]*$/);
  return m?.[1] ?? null;
}

function stripHeading(text: string): string {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => l.trim() !== "");
  const line = i >= 0 ? lines[i] : undefined;
  if (line === undefined) return text;
  lines[i] = line.replace(/^#[ \t]+/, "");
  return lines.join("\n");
}

/** Text shown when editing `e` in place: titled (non-buffer) entries always lead with `# Title`
 *  so editing line 1 renames them and deleting `# ` un-names them — one in-text grammar for both
 *  new `# Title` entries and legacy threads created via `Space`/`N`/`S`. */
export function editableText(e: Entry, isBuffer = false): string {
  if (!e.title || isBuffer) return e.text;
  if (headingTitle(e.text) === e.title) return e.text;
  if (lineIsName(e)) {
    const lines = e.text.split("\n");
    const i = lines.findIndex((l) => l.trim() !== "");
    if (i >= 0) {
      lines[i] = `# ${e.title}`;
      return lines.join("\n");
    }
  }
  return e.text.trim() ? `# ${e.title}\n\n${e.text}` : `# ${e.title}`;
}

export interface TextEditOpts {
  /** True when the editor started from `editableText(e)` (inline row edit), so removing `# `
   *  from a legacy titled entry also clears its title. False preserves legacy titles when editing
   *  body/notes unless the entry already used `# Title` syntax. */
  syncTitle?: boolean;
  isBuffer?: boolean;
}

/** Drafts for saving edited `text` on `e`, keeping `title` in sync with `# Title` on line 1. */
export function textEditDrafts(e: Entry, text: string, opts: TextEditOpts = {}): Draft[] {
  const drafts: Draft[] = [];
  if (text !== e.text) drafts.push({ type: "edit", data: { entry: e.id, text } });
  if (opts.isBuffer) return drafts;
  const next = headingTitle(text);
  const hadHeading = headingTitle(e.text) !== null;
  if (next !== null) {
    if (next !== e.title) drafts.push({ type: "title", data: { entry: e.id, title: next } });
  } else if (e.title && (opts.syncTitle || hadHeading)) {
    drafts.push({ type: "title", data: { entry: e.id, title: null } });
  }
  return drafts;
}

/** Its name; with none, its first line with words (pictures in the text aren't words: imagerefs.ts),
 *  minus markdown heading marks; with no words, what it holds ("Photo", "2 photos and a sketch"),
 *  as the phone names it. */
export function titleOf(e: Entry | undefined): string {
  if (!e) return "";
  if (e.title) return e.title;
  return lineOf(firstLine(withoutImages(e.text))) || picturesName([...e.attachments, ...imagesIn(e.text)]);
}

/** Is its first line its name? (With no name said, its first line is where its text begins.) */
export const lineIsName = (e: Entry): boolean => !!e.title && lineOf(firstLine(e.text)) === e.title;

/** An entry with no words, by its pictures (the phone's Entry.name): a sketch is a PNG (the phone
 *  draws them white on black), a photo anything else; photos first, "a sketch" after "and";
 *  nothing at all, "Nothing". */
export function picturesName(attachments: readonly { ext: string }[]): string {
  const sketches = attachments.filter((a) => a.ext.toLowerCase() === "png").length;
  const photos = attachments.length - sketches;
  const part = (n: number, one: string, many: string, a = false): string =>
    n === 1 ? (a ? `a ${one}` : one) : `${String(n)} ${many}`;
  const parts = [
    ...(photos ? [part(photos, "photo", "photos")] : []),
    ...(sketches ? [part(sketches, "sketch", "sketches", photos > 0)] : []),
  ];
  const name = parts.join(" and ");
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : "Nothing";
}

/** Its document: everything after the name's line, or all of it when that isn't its name. */
export function bodyOf(e: Entry | undefined): string {
  if (!e) return "";
  if (!lineIsName(e)) return e.text.trim();
  const lines = e.text.split("\n");
  const i = lines.findIndex((l) => l.trim() !== "");
  return i < 0
    ? ""
    : lines
        .slice(i + 1)
        .join("\n")
        .trim();
}

/** Replace the body (a thread's notes), keeping the title line as written (if it is one). */
export function withBody(e: Entry, body: string): string {
  const notes = body.trim();
  if (!lineIsName(e)) return notes;
  const title = firstLine(e.text);
  return notes ? `${title}\n\n${notes}` : title;
}

/** Replace the title line, keeping the body. */
export function withTitle(e: Entry, title: string): string {
  const body = bodyOf(e);
  return body ? `${title}\n\n${body}` : title;
}

/** A new entry so named: its name, as its text and its title (a thread made by its name). */
export const namedEntry = (entry: string, name: string): Draft[] => [
  { type: "create", data: { entry, text: name } },
  { type: "title", data: { entry, title: name } },
];

/** Named `title`: the name, and the first line too where that is its name, so the phone, which
 *  shows first lines, follows. Preserves `# ` on `# Title` entries; with no name said yet, the
 *  text stays as it is. */
export function renaming(e: Entry, title: string): Draft[] {
  const drafts: Draft[] = [{ type: "title", data: { entry: e.id, title } }];
  const headed = headingTitle(e.text) !== null;
  const text = withTitle(e, headed ? `# ${title}` : title);
  if (lineIsName(e) && text !== e.text) drafts.push({ type: "edit", data: { entry: e.id, text } });
  return drafts;
}

/** Remove `e`'s explicit title, stripping a leading `# ` on line 1 if present (keeping the words). */
export function unnaming(e: Entry): Draft[] {
  const drafts: Draft[] = [];
  if (e.title) drafts.push({ type: "title", data: { entry: e.id, title: null } });
  if (headingTitle(e.text) !== null) {
    const text = stripHeading(e.text);
    if (text !== e.text) drafts.push({ type: "edit", data: { entry: e.id, text } });
  }
  return drafts;
}
