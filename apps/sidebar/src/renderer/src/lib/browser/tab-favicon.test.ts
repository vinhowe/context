import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { resolveTabFaviconState } from "./tab-favicon.js";

const BROWSER_DIR = dirname(fileURLToPath(import.meta.url));

function readBrowserFile(name: string): string {
  return readFileSync(resolve(BROWSER_DIR, name), "utf8");
}

describe("browser tab favicon error handling (ctx-3f0186)", () => {
  it("renders an image until that exact favicon URL fails, then resets on URL change or recovery", () => {
    const broken = "https://missing.example/favicon.ico";
    const next = "https://valid.example/favicon.png";

    expect(resolveTabFaviconState(broken, null)).toBe("image");
    expect(resolveTabFaviconState(broken, broken)).toBe("blank");
    expect(resolveTabFaviconState(`  ${broken}  `, broken)).toBe("blank");
    expect(resolveTabFaviconState(next, broken)).toBe("image");
    expect(resolveTabFaviconState(broken, null)).toBe("image");
    expect(resolveTabFaviconState("", null)).toBe("blank");
    expect(resolveTabFaviconState("   ", null)).toBe("blank");
  });

  it("wires BrowserSidebarTabs through BrowserTabFavicon with a keyed img and blank aligned fallback", () => {
    const sidebarTabs = readBrowserFile("BrowserSidebarTabs.svelte");
    expect(sidebarTabs).toContain("<BrowserTabFavicon src={tab.favicon} />");
    expect(sidebarTabs).not.toContain("<img");

    const tabFavicon = readBrowserFile("BrowserTabFavicon.svelte");
    expect(tabFavicon).toContain("{#key normalizedSrc}");
    expect(tabFavicon).toContain("onerror=");
    expect(tabFavicon).toContain('<span class="size-3.5 shrink-0" aria-hidden="true" data-favicon-blank></span>');
    expect(tabFavicon).not.toContain("<Icon");
  });
});
