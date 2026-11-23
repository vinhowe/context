// An entry's text as title and body: its name (`title`, docs/outliner.md) if it has one, or else
// its first non-empty line; the rest its body (a thread's notes). A name that is the first line
// (as the phone still shows it) leaves that line out of the body; one that isn't (an offshoot's
// paragraph, named) leaves the whole text as the body.
import type { Draft } from "./events";
import { imagesIn, withoutImages } from "./imagerefs";
import type { Entry } from "./model";

const lineOf = (l: string): string => l.replace(/^#+\s*/, "").trim();
const firstLine = (text: string): string => text.split("\n").find((l) => l.trim() !== "") ?? "";

/** Its name; with none, its first line with words (pictures in the text aren't words: imagerefs.ts),
 *  minus markdown heading marks; with no words, what it holds ("Photo", "2 photos and a sketch"),
 *  as the phone names it. */
export function titleOf(e: Entry | undefined): string {
  if (!e) return "";
  if (e.title) return e.title;
  return lineOf(firstLine(withoutImages(e.text))) || picturesName([...e.attachments, ...imagesIn(e.text)]);
}

/** Is its first line its name (said, or by default)? */
const lineIsName = (e: Entry): boolean => !e.title || lineOf(firstLine(e.text)) === e.title;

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

/** Everything after the title line (all of it, when its name isn't its first line). */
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

/** Named `title`: the name, and the first line too where that is its name (one said, or none
 *  said yet), so the phone, which shows first lines, follows. */
export function renaming(e: Entry, title: string): Draft[] {
  const drafts: Draft[] = [{ type: "title", data: { entry: e.id, title } }];
  const text = withTitle(e, title);
  if (lineIsName(e) && text !== e.text) drafts.push({ type: "edit", data: { entry: e.id, text } });
  return drafts;
}
