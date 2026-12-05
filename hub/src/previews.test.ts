import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Fetched, Fetcher } from "./pagefetch.ts";
import { iconOfPage, metaOfPage, titleOfPage } from "./pagemeta.ts";
import { Previews } from "./previews.ts";
import { AssetStore } from "./store.ts";

const PNG = Buffer.from("89504e470d0a1a0a0000", "hex");
const PAGE = `<html><head><title>Ignored title</title>
<meta property="og:title" content="Sparse &amp; dense">
<meta property="og:description" content="A study of features">
<meta property="og:image" content="/card.png"><meta property="og:site_name" content="arXiv">
<link rel="icon" href="/favicon.png"></head><body>…</body></html>`;

/** A web of a few pages, counting what's asked. */
function web(pages: Record<string, Fetched>): { get: Fetcher; asked: string[] } {
  const asked: string[] = [];
  return { asked, get: (url) => (asked.push(url), Promise.resolve(pages[url] ?? null)) };
}
const html = (url: string, body: string): Fetched => ({
  url,
  type: "text/html; charset=utf-8",
  body: Buffer.from(body),
});
const png = (url: string): Fetched => ({ url, type: "image/png", body: PNG });

function previews(get: Fetcher): { p: Previews; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "previews-"));
  return { p: new Previews(join(dir, "previews.jsonl"), new AssetStore(join(dir, "assets")), get), dir };
}

describe("link previews", () => {
  it("a page's card from what it tells previews, its image and icon kept as assets, asked once", async () => {
    const { get, asked } = web({
      "https://arxiv.org/abs/1": html("https://arxiv.org/abs/1", PAGE),
      "https://arxiv.org/card.png": png("https://arxiv.org/card.png"),
      "https://arxiv.org/favicon.png": png("https://arxiv.org/favicon.png"),
    });
    const { p, dir } = previews(get);
    const got = await p.of("https://arxiv.org/abs/1");
    expect(got).toMatchObject({ title: "Sparse & dense", description: "A study of features", site: "arXiv" });
    expect(got.image).toMatch(/^[0-9a-f]{64}\.png$/);
    expect(got.icon).toBe(got.image); // (the same bytes here)
    await p.of("https://arxiv.org/abs/1");
    expect(asked.filter((u) => u === "https://arxiv.org/abs/1")).toHaveLength(1);
    // Kept across a restart.
    const again = new Previews(join(dir, "previews.jsonl"), new AssetStore(join(dir, "assets")), get);
    expect((await again.of("https://arxiv.org/abs/1")).title).toBe("Sparse & dense");
    expect(readFileSync(join(dir, "previews.jsonl"), "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("a YouTube video by its oEmbed; what a browser said, as told", async () => {
    const video = "https://www.youtube.com/watch?v=abc";
    const { get } = web({
      [`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(video)}`]: {
        url: "x",
        type: "application/json",
        body: Buffer.from(
          JSON.stringify({ title: "A talk", author_name: "A channel", thumbnail_url: "https://i.ytimg.com/t.jpg" }),
        ),
      },
      "https://i.ytimg.com/t.jpg": { url: "x", type: "image/jpeg", body: PNG },
    });
    const { p } = previews(get);
    expect(await p.of(video)).toMatchObject({ title: "A talk", description: "A channel", site: "YouTube" });
    const post = await p.said("https://x.com/a/status/1", { title: "A on X", description: "words" });
    expect(post).toMatchObject({ title: "A on X", description: "words" });
    expect(await p.of("https://x.com/a/status/1")).toBe(post);
  });

  it("reads og:, twitter: and plain meta, resolving the image against the page", () => {
    expect(metaOfPage(PAGE, "https://arxiv.org/abs/1")).toEqual({
      title: "Sparse & dense",
      description: "A study of features",
      image: "https://arxiv.org/card.png",
      site: "arXiv",
      icon: "https://arxiv.org/favicon.png",
    });
    expect(titleOfPage("<head><title>\n  Tom &amp; Jerry&#39;s   page </title></head>")).toBe("Tom & Jerry's page");
    expect(titleOfPage(`<meta name='twitter:title' content='Tweeted'>`)).toBe("Tweeted");
    expect(titleOfPage("<p>no title</p>")).toBeUndefined();
    expect(iconOfPage(`<link rel="stylesheet" href="s.css">`, "https://ex.example/a/b")).toBe(
      "https://ex.example/favicon.ico",
    );
  });
});
