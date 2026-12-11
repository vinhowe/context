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

  it("wires all browser and timeline favicon surfaces through BrowserTabFavicon with a blank aligned fallback", () => {
    const sidebarTabs = readBrowserFile("BrowserSidebarTabs.svelte");
    expect(sidebarTabs).toContain("<BrowserTabFavicon src={tab.favicon} />");
    expect(sidebarTabs).not.toContain("<img");

    const timelineFiles = [
      "../timeline/TimelineTaskCard.svelte",
      "../timeline/TaskTimelineSidebar.svelte",
      "../timeline/TimelineClosedTabs.svelte",
      "../timeline/WorkspaceMruSwitcher.svelte",
      "../timeline/TaskLinkPicker.svelte",
    ];
    for (const rel of timelineFiles) {
      const src = readBrowserFile(rel);
      expect(src, rel).toContain("<BrowserTabFavicon");
      expect(src, rel).not.toContain("<img");
    }

    const tabFavicon = readBrowserFile("BrowserTabFavicon.svelte");
    expect(tabFavicon).toContain("{#key normalizedSrc}");
    expect(tabFavicon).toContain("onerror=");
    expect(tabFavicon).toContain("data-favicon-blank");
    expect(tabFavicon).not.toContain("<Icon");
  });
});
