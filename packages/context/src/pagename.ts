// A name for a page that hasn't said its own: an Instagram post opened over the feed keeps the
// title "Instagram". Who it's by and its first words, where the page shows them (Instagram puts a
// post's author in its header and its caption in its h1), said as Instagram's own titles say them;
// else what it is and who by, from its address. Never the address itself.

const WORDS = 100;

/** What the address says it is: a kind, and who by (when the address says). */
function kindOf(url: string): { kind: string; by: string | null } {
  const story = /instagram\.com\/stories\/([\w.]+)\//.exec(url);
  if (story) return { kind: "story", by: story[1] ?? null };
  if (url.includes("instagram.com/reel/")) return { kind: "Instagram reel", by: null };
  if (url.includes("instagram.com/")) return { kind: "Instagram post", by: null };
  const x = /x\.com\/(\w+)\/status\//.exec(url);
  if (x) return { kind: "post on X", by: x[1] ?? null };
  return { kind: url.includes("/shorts/") ? "YouTube short" : "YouTube video", by: null };
}

/** Its first words, no longer than a title should be. */
const firstWords = (words: string): string => (words.length > WORDS ? `${words.slice(0, WORDS).trimEnd()}…` : words);

/** What it is and who by, said from its address. */
function plainName(kind: string, by: string | null): string {
  if (kind === "story") return `@${by ?? "someone"}'s story`;
  if (kind === "post on X") return `@${by ?? "someone"}'s post on X`;
  return by ? `${kind} by @${by}` : kind;
}

/** Its name from what was found on the page (`by`, its first `words`), else from its address. */
export function nameFrom(url: string, found: { by?: string | null; words?: string | null }): string {
  const { kind, by: fromUrl } = kindOf(url);
  const by = found.by ?? fromUrl;
  const words = found.words?.replace(/\s+/g, " ").trim();
  if (!by || !words) return plainName(kind, by);
  return `${by} on ${kind === "post on X" ? "X" : "Instagram"}: "${firstWords(words)}"`;
}

/** The open post on the page: over the feed, or on its own. */
const openPost = (): Element | null =>
  document.querySelector('[role="dialog"] article') ?? document.querySelector("main article");

/** The open post's author and caption, where Instagram shows them (over the feed, or on its own). */
function onPage(): { by: string | null; words: string | null } {
  const post = openPost();
  const href = post?.querySelector('header a[href^="/"]')?.getAttribute("href") ?? "";
  return { by: /^\/([\w.]+)\/?$/.exec(href)?.[1] ?? null, words: post?.querySelector("h1")?.textContent ?? null };
}

/** A name for the page at `url`, which hasn't said its own. */
export const pageName = (url: string): string => nameFrom(url, url.includes("instagram.com/") ? onPage() : {});
