// Link previews, kept on the hub for every device: per address, what a card needs (title,
// description, image, site) and the site's icon; the image and icon in the asset store, by their
// hash. Asked about an address it doesn't know, the hub fetches it once, from the site itself (never
// a preview or icon service; YouTube by its oEmbed); a page you're logged in to (X, Instagram) is
// told instead, by Context, from the page in your browser. Kept in previews.jsonl beside the log,
// one line a preview, the latest standing; nothing goes in the log of facts. One with nothing found
// is asked again after a week.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { fromWeb, youTube, type Fetcher } from "./pagefetch.ts";
import { metaOfPage } from "./pagemeta.ts";
import type { AssetStore } from "./store.ts";

export interface Preview {
  url: string;
  title?: string;
  description?: string;
  /** The image's asset name. */
  image?: string;
  site?: string;
  /** The site's icon's asset name. */
  icon?: string;
  /** When it was found (ISO). */
  at: string;
}

/** What a page in your browser says of itself (Context): its image as an address, to be fetched. */
export interface Said {
  title?: string;
  description?: string;
  image?: string;
  site?: string;
}

const PAGE_BYTES = 1024 * 1024;
const IMAGE_BYTES = 3 * 1024 * 1024;
const AGAIN_MS = 7 * 24 * 3600_000;
const EXT: Partial<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
  "image/svg+xml": "svg",
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isPreview = (v: unknown): v is Preview => isRecord(v) && typeof v.url === "string" && typeof v.at === "string";
const found = (p: Preview): boolean => !!(p.title ?? p.image);

export class Previews {
  private readonly byUrl = new Map<string, Preview>();
  private readonly icons = new Map<string, Promise<string | undefined>>();
  private readonly asking = new Map<string, Promise<Preview>>();
  private readonly file: string;
  private readonly assets: AssetStore;
  private readonly get: Fetcher;

  constructor(file: string, assets: AssetStore, get: Fetcher = fromWeb) {
    this.file = file;
    this.assets = assets;
    this.get = get;
    if (!existsSync(file)) return;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      try {
        const v: unknown = JSON.parse(line);
        if (isPreview(v)) this.byUrl.set(v.url, v);
      } catch {
        // (a line cut short by a crash: the next one stands)
      }
    }
  }

  /** The preview of `url`: kept, else found now (once, however many ask). */
  of(url: string): Promise<Preview> {
    const kept = this.byUrl.get(url);
    if (kept && (found(kept) || Date.now() - Date.parse(kept.at) < AGAIN_MS)) return Promise.resolve(kept);
    let p = this.asking.get(url);
    if (!p) {
      p = this.find(url).finally(() => this.asking.delete(url));
      this.asking.set(url, p);
    }
    return p;
  }

  /** What a page in your browser said of itself, kept as its preview. */
  async said(url: string, s: Said): Promise<Preview> {
    const image = s.image ? await this.image(s.image) : undefined;
    const p: Preview = {
      url,
      ...(s.title ? { title: s.title } : {}),
      ...(s.description ? { description: s.description } : {}),
      ...(image ? { image } : {}),
      ...(s.site ? { site: s.site } : {}),
      ...(await this.iconOf(url)),
      at: new Date().toISOString(),
    };
    return this.keep(p);
  }

  private keep(p: Preview): Preview {
    this.byUrl.set(p.url, p);
    appendFileSync(this.file, JSON.stringify(p) + "\n");
    return p;
  }

  private async find(url: string): Promise<Preview> {
    const yt = await youTube(this.get, url);
    if (yt) return this.said(url, { ...yt, ...(yt.by ? { description: yt.by } : {}), site: "YouTube" });
    const page = await this.get(url, PAGE_BYTES);
    if (!page?.type.includes("html"))
      return this.keep({ url, ...(await this.iconOf(url)), at: new Date().toISOString() });
    const meta = metaOfPage(page.body.toString("utf8"), page.url);
    const origin = new URL(url).origin;
    if (!this.icons.has(origin)) this.icons.set(origin, this.image(meta.icon));
    return this.said(url, meta);
  }

  /** The site's icon, as its asset (asked once per site, from the site's front page). */
  private async iconOf(url: string): Promise<{ icon?: string }> {
    const origin = new URL(url).origin;
    let p = this.icons.get(origin);
    if (!p) {
      p = this.get(origin + "/", PAGE_BYTES).then((page) =>
        this.image(
          page?.type.includes("html") ? metaOfPage(page.body.toString("utf8"), page.url).icon : `${origin}/favicon.ico`,
        ),
      );
      this.icons.set(origin, p);
    }
    const icon = await p;
    return icon ? { icon } : {};
  }

  /** An image fetched into the asset store: its name there (not an image: undefined). */
  private async image(url: string): Promise<string | undefined> {
    const got = await this.get(url, IMAGE_BYTES);
    const ext = got && EXT[got.type.split(";")[0]?.trim() ?? ""];
    if (!got || !ext || !got.body.length || got.body.length >= IMAGE_BYTES) return undefined;
    const name = `${createHash("sha256").update(got.body).digest("hex")}.${ext}`;
    return this.assets.put(name, got.body) ? name : undefined;
  }
}
