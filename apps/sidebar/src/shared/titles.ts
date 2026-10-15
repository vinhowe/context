// An entry's text as title and body: its first non-empty line is its title (a thread's name),
// the rest its body (a thread's notes).
import { imagesIn, withoutImages } from "./imagerefs";
import type { Entry } from "./model";

/** First line with words (pictures in the text aren't words: imagerefs.ts), minus markdown heading
 *  marks; with no words, what it holds ("Photo", "2 photos and a sketch"), as the phone names it. */
export function titleOf(e: Entry | undefined): string {
  if (!e) return "";
  const line =
    withoutImages(e.text)
      .split("\n")
      .find((l) => l.trim() !== "") ?? "";
  return line.replace(/^#+\s*/, "").trim() || picturesName([...e.attachments, ...imagesIn(e.text)]);
}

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

/** Everything after the title line. */
export function bodyOf(e: Entry | undefined): string {
  if (!e) return "";
  const lines = e.text.split("\n");
  const i = lines.findIndex((l) => l.trim() !== "");
  return i < 0
    ? ""
    : lines
        .slice(i + 1)
        .join("\n")
        .trim();
}

/** Replace the body (a thread's notes), keeping the title line as written. */
export function withBody(e: Entry, body: string): string {
  const title = e.text.split("\n").find((l) => l.trim() !== "") ?? "";
  const notes = body.trim();
  return notes ? `${title}\n\n${notes}` : title;
}

/** Replace the title line, keeping the body. */
export function withTitle(e: Entry, title: string): string {
  const body = bodyOf(e);
  return body ? `${title}\n\n${body}` : title;
}
