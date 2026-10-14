// What a web page's HTML says about itself: its title (for [Title](url) when a link is pasted or
// dropped) and where its icon is (shown before its links). Plain string work, so it runs anywhere
// and is tested without the network. The hub has a superset of this (hub/src/pagemeta.ts: a link's
// whole preview, for its cache); keep the two in step until the sidebar asks the hub instead.

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m: string, e: string) => {
    if (e.startsWith("#")) {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const clean = (s: string): string => decode(s).replace(/\s+/g, " ").trim();

/** A meta tag's content, by its property or name ("og:title"). */
function metaContent(html: string, key: string): string | undefined {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const named = new RegExp(`(?:property|name)\\s*=\\s*["']${key}["']`, "i").test(tag);
    const content = /content\s*=\s*"([^"]*)"|content\s*=\s*'([^']*)'/i.exec(tag);
    if (named && content) return content[1] ?? content[2];
  }
  return undefined;
}

/** The page's title: its <title>, else what it tells link previews (og:, twitter:). */
export function titleOfPage(html: string): string | undefined {
  const t = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const title = clean(t ?? metaContent(html, "og:title") ?? metaContent(html, "twitter:title") ?? "");
  return title || undefined;
}

/** Where the page says its icon is (resolved against `base`), else the site's /favicon.ico. */
export function iconOfPage(html: string, base: string): string {
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = /rel\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1]?.toLowerCase() ?? "";
    const href = /href\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (href && rel.split(/\s+/).includes("icon") && URL.canParse(decode(href), base))
      return new URL(decode(href), base).href;
  }
  return new URL("/favicon.ico", base).href;
}

/** Text for a markdown link's brackets. */
export const linkText = (title: string): string => title.replace(/([[\]\\])/g, "\\$1");
