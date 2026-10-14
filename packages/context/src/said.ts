// What an X or Instagram page says of the post on it, for the hub's preview of its address
// (hub/src/previews.ts POST /preview): the hub can't fetch these without your login, so Context reads
// them from the page in your browser when it keeps one. The post's words and its first picture,
// where these sites put them (an X post's tweetText and pbs.twimg.com media; an Instagram post's h1
// caption and its picture), else what the page tells link previews (og:). YouTube needn't: the hub
// asks its oEmbed.

export interface Said {
  description?: string;
  image?: string;
}

const meta = (k: string): string | undefined =>
  document.querySelector(`meta[property="${k}"],meta[name="${k}"]`)?.getAttribute("content") ?? undefined;

/** The open post's root: over the feed (a dialog), or the page's first. */
const post = (): Element | null =>
  document.querySelector('[role="dialog"] article') ?? document.querySelector("article");

function xPost(): Said {
  const p = post();
  const words = p?.querySelector('[data-testid="tweetText"]')?.textContent ?? meta("og:description");
  const image = p?.querySelector<HTMLImageElement>('img[src*="pbs.twimg.com/media"]')?.src ?? meta("og:image");
  return { ...(words ? { description: words } : {}), ...(image ? { image } : {}) };
}

function instagramPost(): Said {
  const p = post();
  const words = p?.querySelector("h1")?.textContent ?? meta("og:description");
  const pic = [...(p?.querySelectorAll<HTMLImageElement>("img") ?? [])].find((i) => i.naturalWidth >= 300);
  const image = pic?.currentSrc ?? meta("og:image");
  return { ...(words ? { description: words } : {}), ...(image ? { image } : {}) };
}

/** What the page says of the post at `url` (not X or Instagram: nothing). */
export function saidOn(url: string): Said {
  if (url.startsWith("https://x.com/")) return xPost();
  if (url.startsWith("https://www.instagram.com/")) return instagramPost();
  return {};
}
