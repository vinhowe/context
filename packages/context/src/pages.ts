// Watched sites, canonical kept URLs/titles, fallback page names, and off-ramp eligibility.
import { EXTRA_SITES } from "./config";

const WATCHED_SITES: { app: string; hosts: string[] }[] = [
  { app: "X", hosts: ["x.com", "twitter.com"] },
  { app: "YouTube", hosts: ["youtube.com"] },
  { app: "Instagram", hosts: ["instagram.com"] },
  { app: "LinkedIn", hosts: ["linkedin.com"] },
  { app: "Hacker News", hosts: ["news.ycombinator.com"] },
  ...EXTRA_SITES,
];

/** The apps watched, in order. */
export const APPS = WATCHED_SITES.map((s) => s.app);

/** The app a page's host is, if it's one watched. */
export function appOf(host: string): string | undefined {
  return WATCHED_SITES.find((s) => s.hosts.some((h) => host === h || host.endsWith("." + h)))?.app;
}

const RAMPED = new Set(WATCHED_SITES.flatMap((s) => s.hosts));

function youTube(u: URL): string | null {
  const v = u.pathname === "/watch" ? u.searchParams.get("v") : null;
  if (v) return `https://www.youtube.com/watch?v=${v}`;
  const short = /^\/shorts\/([\w-]+)/.exec(u.pathname)?.[1];
  return short ? `https://www.youtube.com/shorts/${short}` : null;
}

function youTubeShort(u: URL): string | null {
  const v = /^\/([\w-]+)/.exec(u.pathname)?.[1];
  return v ? `https://www.youtube.com/watch?v=${v}` : null;
}

function xPost(u: URL): string | null {
  const post = /^\/(\w+)\/status\/(\d+)/.exec(u.pathname);
  return post ? `https://x.com/${post[1] ?? ""}/status/${post[2] ?? ""}` : null;
}

function instagram(u: URL): string | null {
  const m = /^\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]+)/.exec(u.pathname);
  if (m) return `https://www.instagram.com/${m[1] === "reels" ? "reel" : (m[1] ?? "p")}/${m[2] ?? ""}/`;
  const story = /^\/stories\/([\w.]+)\/(\d+)/.exec(u.pathname);
  return story ? `https://www.instagram.com/stories/${story[1] ?? ""}/${story[2] ?? ""}/` : null;
}

const KEPT_SITES: Partial<Record<string, (u: URL) => string | null>> = {
  "instagram.com": instagram,
  "youtube.com": youTube,
  "youtu.be": youTubeShort,
  "x.com": xPost,
  "twitter.com": xPost,
};

/** The page `href` is, if it's one worth keeping: its address, cleaned. */
export function keptUrl(href: string): string | null {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  return KEPT_SITES[u.hostname.replace(/^(www|m|mobile)\./, "")]?.(u) ?? null;
}

/** A page's title without "(3) " in front and " - YouTube" or " / X" behind; null if site-only. */
export function keptTitle(title: string): string | null {
  const t = title
    .replace(/^\(\d+\+?\)\s*/, "")
    .replace(/\s+-\s+YouTube$/, "")
    .replace(/\s+\/\s+(X|Twitter)$/, "")
    .replace(/\s*[•|]\s*Instagram( photos and videos)?$/, "")
    .trim();
  return t && !/^(YouTube|X|Twitter|Instagram)$/.test(t) ? t : null;
}

const hostOf = (href: string): string | null => {
  try {
    return new URL(href).hostname.replace(/^(www|m|mobile)\./, "");
  } catch {
    return null;
  }
};

/** Whether the off-ramp stands in front of a page (watched site feed, not an individual video/post). */
export function rampHere(href: string): boolean {
  const host = hostOf(href);
  return host !== null && RAMPED.has(host) && keptUrl(href) === null;
}

const MAX_WORDS = 100;

function kindOf(url: string): { kind: string; by: string | null } {
  const story = /instagram\.com\/stories\/([\w.]+)\//.exec(url);
  if (story) return { kind: "story", by: story[1] ?? null };
  if (url.includes("instagram.com/reel/")) return { kind: "Instagram reel", by: null };
  if (url.includes("instagram.com/")) return { kind: "Instagram post", by: null };
  const x = /x\.com\/(\w+)\/status\//.exec(url);
  if (x) return { kind: "post on X", by: x[1] ?? null };
  return { kind: url.includes("/shorts/") ? "YouTube short" : "YouTube video", by: null };
}

function plainName(kind: string, by: string | null): string {
  if (kind === "story") return `@${by ?? "someone"}'s story`;
  if (kind === "post on X") return `@${by ?? "someone"}'s post on X`;
  return by ? `${kind} by @${by}` : kind;
}

/** Fallback page name from author/caption found on page, else kind + author from URL. */
export function nameFrom(url: string, found: { by?: string | null; words?: string | null }): string {
  const { kind, by: fromUrl } = kindOf(url);
  const by = found.by ?? fromUrl;
  const words = found.words?.replace(/\s+/g, " ").trim();
  if (!by || !words) return plainName(kind, by);
  const trimmed = words.length > MAX_WORDS ? `${words.slice(0, MAX_WORDS).trimEnd()}…` : words;
  return `${by} on ${kind === "post on X" ? "X" : "Instagram"}: "${trimmed}"`;
}

function onInstagramPage(): { by: string | null; words: string | null } {
  const post = document.querySelector('[role="dialog"] article') ?? document.querySelector("main article");
  const href = post?.querySelector('header a[href^="/"]')?.getAttribute("href") ?? "";
  return { by: /^\/([\w.]+)\/?$/.exec(href)?.[1] ?? null, words: post?.querySelector("h1")?.textContent ?? null };
}

/** A name for the page at `url`, when `document.title` hasn't said its own. */
export const pageName = (url: string): string => nameFrom(url, url.includes("instagram.com/") ? onInstagramPage() : {});
