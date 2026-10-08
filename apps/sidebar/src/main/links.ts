// Links, for the page: a page's title (to make [Title](url) when a link is pasted or dropped, as
// Obsidian's Auto Link Title does) and a site's icon (shown before its links). Fetched here, from
// the site itself (no icon service sees what you read), so the page's own policy stays closed.
// Icons are kept on disk, one file per site, so each is asked once (a site with none is asked
// again after a week).
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { net } from "electron";
import { iconOfPage, titleOfPage } from "$shared/pagemeta";

const TIMEOUT_MS = 6000;
/** A page's title can come late (YouTube's is 700KB in), but reading stops once it's been seen. */
const TITLE_BYTES = 3 * 1024 * 1024;
/** Where a page's icon is, is said in its head. */
const HEAD_BYTES = 512 * 1024;
const ICON_BYTES = 128 * 1024;
const NONE_FOR_MS = 7 * 24 * 60 * 60_000;
const HOST = /^[a-z0-9.-]+$/;

/** An http(s) link, or nothing (what the page sends is checked, not trusted). */
function webUrl(url: unknown): URL | null {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

const TITLE_END = Buffer.from("</title>");

/** Does `chunk` hold the end of a title? (Split across two chunks, it's found in the next.) */
const endsTitle = (chunk: Uint8Array): boolean =>
  Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length).includes(TITLE_END);

/** A response's body, at most `max` bytes of it, and no further than a title's end. */
async function bodyOf(res: Response, max: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  while (reader && size < max) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    if (endsTitle(value)) break;
  }
  void reader?.cancel();
  const out = new Uint8Array(Math.min(size, max));
  let at = 0;
  for (const p of parts) {
    out.set(p.subarray(0, out.length - at), at);
    at += p.length;
    if (at >= out.length) break;
  }
  return out;
}

/** GET, giving up after a few seconds: the final URL, its type, and up to `max` bytes. */
async function get(url: string, max: number): Promise<{ url: string; type: string; body: Uint8Array } | null> {
  const abort = new AbortController();
  const timer = setTimeout(() => {
    abort.abort();
  }, TIMEOUT_MS);
  try {
    const res = await net.fetch(url, { signal: abort.signal });
    if (!res.ok) return null;
    // (Electron's fetch can leave the final URL empty: then it's the one asked for.)
    return { url: res.url || url, type: res.headers.get("content-type") ?? "", body: await bodyOf(res, max) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The title of the page at `url`, if it has one. */
export async function pageTitle(url: unknown): Promise<string | null> {
  const u = webUrl(url);
  const page = u && (await get(u.href, TITLE_BYTES));
  if (!page?.type.includes("html")) return null;
  return titleOfPage(new TextDecoder().decode(page.body)) ?? null;
}

/** Fetch a site's icon: where its home page says it is, else /favicon.ico; as a data URL. */
async function fetchIcon(origin: string): Promise<string | null> {
  const home = await get(origin, HEAD_BYTES);
  const where = home?.type.includes("html")
    ? iconOfPage(new TextDecoder().decode(home.body), home.url)
    : `${origin}/favicon.ico`;
  const icon = await get(where, ICON_BYTES);
  if (!icon?.type.startsWith("image/") || !icon.body.length) return null;
  return `data:${icon.type.split(";")[0] ?? "image/png"};base64,${Buffer.from(icon.body).toString("base64")}`;
}

export class Icons {
  private readonly asked = new Map<string, Promise<string | null>>();

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  /** The icon of the site `url` is on (a data URL), from disk if it's been fetched. */
  of(url: unknown): Promise<string | null> {
    const u = webUrl(url);
    if (!u || !HOST.test(u.hostname)) return Promise.resolve(null);
    const host = u.hostname;
    let p = this.asked.get(host);
    if (!p) this.asked.set(host, (p = this.load(host, u.origin)));
    return p;
  }

  private async load(host: string, origin: string): Promise<string | null> {
    const file = join(this.dir, `${host}.txt`);
    if (existsSync(file)) {
      const kept = readFileSync(file, "utf8");
      if (kept) return kept;
      if (Date.now() - statSync(file).mtimeMs < NONE_FOR_MS) return null;
    }
    const icon = await fetchIcon(origin);
    writeFileSync(file, icon ?? "");
    return icon;
  }
}
