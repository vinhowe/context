// Fetching for link previews (previews.ts), from the sites themselves: a page's HTML, an image's
// bytes, YouTube's oEmbed. Every fetch has a time limit and a size cap, and an error is no answer,
// never a throw.

const TIMEOUT_MS = 6000;
const UA = "Mozilla/5.0 (compatible; context-hub link previews)";

/** What came back: the address it ended at, its type, and up to `max` bytes of it. */
export interface Fetched {
  url: string;
  type: string;
  body: Buffer;
}

export type Fetcher = (url: string, max: number) => Promise<Fetched | null>;

/** Nothing that says it's larger than this is read at all. */
const TOO_BIG = 8 * 1024 * 1024;

/** The body, up to `max` bytes of it (one that says it's huge: nothing; chunked streams stop at `max`). */
async function capped(res: Response, max: number): Promise<Buffer> {
  if (Number(res.headers.get("content-length") ?? 0) > TOO_BIG) return Buffer.alloc(0);
  const body = res.body as ReadableStream<Uint8Array> | null;
  const reader = body?.getReader();
  if (!reader) return Buffer.from(await res.arrayBuffer()).subarray(0, max);
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < max) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const value = chunk.value;
      const take = Math.min(value.byteLength, max - size);
      parts.push(take === value.byteLength ? value : value.subarray(0, take));
      size += take;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(parts, size);
}

/** From the network. */
export const fromWeb: Fetcher = async (url, max) => {
  try {
    const res = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    return { url: res.url || url, type: res.headers.get("content-type") ?? "", body: await capped(res, max) };
  } catch {
    return null;
  }
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** A YouTube video's or short's oEmbed: its title, channel and thumbnail (not a video: null). */
export async function youTube(
  get: Fetcher,
  url: string,
): Promise<{ title?: string; by?: string; image?: string } | null> {
  if (!/^https:\/\/(www\.)?(youtube\.com\/(watch|shorts)|youtu\.be\/)/.test(url)) return null;
  const got = await get(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, 64 * 1024);
  let v: unknown;
  try {
    v = got ? JSON.parse(got.body.toString("utf8")) : null;
  } catch {
    return null;
  }
  if (!isRecord(v)) return null;
  const str = (k: string): string | undefined => (typeof v[k] === "string" ? v[k] : undefined);
  const [title, by, image] = [str("title"), str("author_name"), str("thumbnail_url")];
  return { ...(title ? { title } : {}), ...(by ? { by } : {}), ...(image ? { image } : {}) };
}
