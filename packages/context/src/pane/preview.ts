// A link's preview, from the hub's cache (hub/src/previews.ts: GET /preview?url=), for the panes:
// the icon before a link, a link's title, and the off-ramp's cards. Pictures come back as data URLs:
// a page Context draws on (an https site) can't show the hub's plain-http ones. Asked once each.
import { HUB_HTTP_URL } from "../config";

const HUB = HUB_HTTP_URL;
/** Pictures larger than this aren't shown on a card (they'd crawl through the messages). */
const MAX_IMAGE = 800 * 1024;

export interface Preview {
  title?: string;
  description?: string;
  site?: string;
  image?: string;
  icon?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: Record<string, unknown>, k: string): string | undefined =>
  typeof v[k] === "string" ? v[k] : undefined;

const asked = new Map<string, Promise<Preview>>();
const pictures = new Map<string, Promise<string | undefined>>();

/** The hub's asset `name` as a data URL (too big, or not there: undefined). */
function picture(name: string): Promise<string | undefined> {
  let p = pictures.get(name);
  if (!p) {
    p = (async () => {
      const res = await fetch(`${HUB}/assets/${encodeURIComponent(name)}`);
      const blob = await res.blob();
      if (!res.ok || blob.size > MAX_IMAGE) return undefined;
      return new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => {
          resolve(typeof r.result === "string" ? r.result : "");
        };
        r.onerror = reject;
        r.readAsDataURL(blob);
      });
    })().catch(() => undefined);
    pictures.set(name, p);
  }
  return p;
}

async function ask(url: string): Promise<Preview> {
  const v: unknown = await (await fetch(`${HUB}/preview?url=${encodeURIComponent(url)}`)).json();
  if (!isRecord(v)) return {};
  const named = (n: string | undefined): Promise<string | undefined> => (n ? picture(n) : Promise.resolve(undefined));
  const [image, icon] = await Promise.all([named(str(v, "image")), named(str(v, "icon"))]);
  const [title, description, site] = [str(v, "title"), str(v, "description"), str(v, "site")];
  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(site ? { site } : {}),
    ...(image ? { image } : {}),
    ...(icon ? { icon } : {}),
  };
}

/** The preview of `url` (nothing known, or the hub out of reach: an empty one). */
export function previewOf(url: string): Promise<Preview> {
  let p = asked.get(url);
  if (!p) {
    p = ask(url).catch(() => ({}));
    asked.set(url, p);
  }
  return p;
}
