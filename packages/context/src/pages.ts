// Pages worth keeping a link to from Scrolling (the user: a video watched, a post looked at): a
// YouTube video or short, an X post, an Instagram post, reel, video or story. Each by its address with only what says which it is (no
// timestamps, playlists or trackers), and its title without the site's name and unread count.

/** A YouTube video or short, by its id. */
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

/** An X post, by its author and number. */
function xPost(u: URL): string | null {
  const post = /^\/(\w+)\/status\/(\d+)/.exec(u.pathname);
  return post ? `https://x.com/${post[1] ?? ""}/status/${post[2] ?? ""}` : null;
}

/** An Instagram post, reel (from the reels feed too), video or story, by its code. */
function instagram(u: URL): string | null {
  const m = /^\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]+)/.exec(u.pathname);
  if (m) return `https://www.instagram.com/${m[1] === "reels" ? "reel" : (m[1] ?? "p")}/${m[2] ?? ""}/`;
  const story = /^\/stories\/([\w.]+)\/(\d+)/.exec(u.pathname);
  return story ? `https://www.instagram.com/stories/${story[1] ?? ""}/${story[2] ?? ""}/` : null;
}

const SITES: Partial<Record<string, (u: URL) => string | null>> = {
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
  return SITES[u.hostname.replace(/^(www|m|mobile)\./, "")]?.(u) ?? null;
}

/** A page's title without "(3) " in front and " - YouTube" or " / X" behind; null if that leaves
 *  only the site's name (the page hasn't said its own yet). */
export function keptTitle(title: string): string | null {
  const t = title
    .replace(/^\(\d+\+?\)\s*/, "")
    .replace(/\s+-\s+YouTube$/, "")
    .replace(/\s+\/\s+(X|Twitter)$/, "")
    .replace(/\s*[•|]\s*Instagram( photos and videos)?$/, "")
    .trim();
  return t && !/^(YouTube|X|Twitter|Instagram)$/.test(t) ? t : null;
}

/** The sites whose pages the off-ramp stands in front of. */
const RAMPED = new Set(["x.com", "twitter.com", "youtube.com", "instagram.com", "linkedin.com"]);

/** The sites let through for now: no off-ramp, no pre-flight, no side panel needed (the user let
 *  LinkedIn and X through 2026-11-17, covered them again 2026-11-21, and let X through again
 *  2026-11-24). */
const OPEN_FOR_NOW = new Set(["x.com", "twitter.com"]);

const hostOf = (href: string): string | null => {
  try {
    return new URL(href).hostname.replace(/^(www|m|mobile)\./, "");
  } catch {
    return null;
  }
};

/** Whether a page is let through for now (OPEN_FOR_NOW). */
export const openForNow = (href: string): boolean => OPEN_FOR_NOW.has(hostOf(href) ?? "");

/** Whether the off-ramp stands in front of a page (offramp.ts): any of X's, YouTube's, Instagram's
 *  or LinkedIn's (the user: feeds or not), but a video or a post, which has its pre-flight instead,
 *  and not on a site let through for now. */
export function rampHere(href: string): boolean {
  const host = hostOf(href);
  return host !== null && RAMPED.has(host) && !OPEN_FOR_NOW.has(host) && keptUrl(href) === null;
}
