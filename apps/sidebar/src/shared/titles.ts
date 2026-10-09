// An entry's text as title and body: its first non-empty line is its title (a thread's name),
// the rest its body (a thread's notes).
import type { Entry } from "./model";

/** First non-empty line, minus markdown heading marks. */
export function titleOf(e: Entry | undefined): string {
  if (!e) return "";
  const line = e.text.split("\n").find((l) => l.trim() !== "") ?? "";
  return line.replace(/^#+\s*/, "").trim() || "Untitled";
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

/** Replace the title line, keeping the body. */
export function withTitle(e: Entry, title: string): string {
  const body = bodyOf(e);
  return body ? `${title}\n\n${body}` : title;
}
