import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserZoomStore, zoomHostOf } from "./zoom-store.js";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "browser-zoom-"));
  temps.push(dir);
  return dir;
}

describe("BrowserZoomStore", () => {
  it("extracts http/https hosts and ignores internal URLs", () => {
    expect(zoomHostOf("https://GitHub.com/org/repo")).toBe("github.com");
    expect(zoomHostOf("http://localhost:3000/app")).toBe("localhost");
    expect(zoomHostOf("about:blank")).toBeNull();
    expect(zoomHostOf("chrome-extension://abc/popup.html")).toBeNull();
  });

  it("persists per-host zoom levels across reloads and clears entry when reset to 1", () => {
    const dir = makeDir();
    const store = new BrowserZoomStore(dir);
    expect(store.getForUrl("https://news.ycombinator.com/")).toBe(1);

    expect(store.setForUrl("https://news.ycombinator.com/news", 1.25)).toBe("news.ycombinator.com");
    expect(store.setForUrl("https://docs.rs/tokio", 4.5)).toBe("docs.rs");

    const reloaded = new BrowserZoomStore(dir);
    expect(reloaded.getForUrl("https://news.ycombinator.com/item?id=1")).toBe(1.25);
    expect(reloaded.getForUrl("https://docs.rs/serde")).toBe(3);

    reloaded.setForUrl("https://news.ycombinator.com/", 1);
    const afterReset = new BrowserZoomStore(dir);
    expect(afterReset.getForUrl("https://news.ycombinator.com/")).toBe(1);
  });
});
