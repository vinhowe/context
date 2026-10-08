// What in a drag is a link: the drop's URI list, else plain text that's one link (drop.ts).

/** The links in a drop: its URI list's, else its plain text when that's one link. */
export function linksIn(uriList: string, text: string): string[] {
  const listed = uriList
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (listed.length) return listed;
  const t = text.trim();
  return /^https?:\/\/\S+$/i.test(t) ? [t] : [];
}
