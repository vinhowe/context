// What a web page's HTML says about itself, for a link's preview (previews.ts): its title, what it
// tells link previews (og:, twitter:: description, image, site), and where its icon is. Plain string
// work, so it runs anywhere and is tested without the network. A superset of the sidebar's
// apps/sidebar/src/shared/pagemeta.ts (title and icon, for its own fetching), which it will replace
// once the sidebar asks the hub: keep the two in step until then.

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

/** The first of these meta tags the page has, cleaned (none: undefined). */
function firstMeta(html: string, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = metaContent(html, k);
    if (v !== undefined && clean(v)) return clean(v);
  }
  return undefined;
}

/** An address the page gave, resolved against `base` (none, or not one: undefined). */
function resolved(href: string | undefined, base: string): string | undefined {
  if (!href || !URL.canParse(decode(href), base)) return undefined;
  const u = new URL(decode(href), base);
  return u.protocol === "http:" || u.protocol === "https:" ? u.href : undefined;
}

/** The page's title: its <title>, else what it tells link previews. */
function titleOfPage(html: string): string | undefined {
  const t = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const own = clean(t ?? "");
  return own ? own : firstMeta(html, ["og:title", "twitter:title"]);
}

/** Where the page says its icon is (resolved against `base`), else the site's /favicon.ico. */
function iconOfPage(html: string, base: string): string {
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = /rel\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1]?.toLowerCase() ?? "";
    const href = /href\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (href && rel.split(/\s+/).includes("icon") && URL.canParse(decode(href), base))
      return new URL(decode(href), base).href;
  }
  return new URL("/favicon.ico", base).href;
}

export interface PageMeta {
  title?: string;
  description?: string;
  /** The preview image's address. */
  image?: string;
  site?: string;
  /** The icon's address. */
  icon: string;
}

/** Everything a link's card needs, as the page says it (`base`: where it was fetched from). */
export function metaOfPage(html: string, base: string): PageMeta {
  const title = firstMeta(html, ["og:title", "twitter:title"]) ?? titleOfPage(html);
  const description = firstMeta(html, ["og:description", "twitter:description", "description"]);
  const image = resolved(firstMeta(html, ["og:image", "og:image:url", "twitter:image", "twitter:image:src"]), base);
  const site = firstMeta(html, ["og:site_name"]);
  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(image ? { image } : {}),
    ...(site ? { site } : {}),
    icon: iconOfPage(html, base),
  };
}
