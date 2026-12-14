import { describe, expect, it } from "vitest";
// Module imports keep the source assertions visible to Vitest's incremental dependency tracker.
import AllWorkspaceSidebar from "../timeline/AllWorkspaceSidebar.svelte?raw";
import TimelineTaskCard from "../timeline/TimelineTaskCard.svelte?raw";
import TaskTimelineSidebar from "../timeline/TaskTimelineSidebar.svelte?raw";
import TimelineClosedTabs from "../timeline/TimelineClosedTabs.svelte?raw";
import OverlayMruSwitcher from "../overlay/OverlayMruSwitcher.svelte?raw";
import TaskLinkPicker from "../timeline/TaskLinkPicker.svelte?raw";
import tabFavicon from "./BrowserTabFavicon.svelte?raw";
import { resolveTabFaviconState } from "./tab-favicon.js";

describe("browser tab favicon error handling (ctx-3f0186)", () => {
  it("renders an image until that exact favicon URL fails, then resets on URL change or recovery", () => {
    const broken = "https://missing.example/favicon.ico";
    const next = "https://valid.example/favicon.png";

    expect(resolveTabFaviconState(broken, null)).toBe("image");
    expect(resolveTabFaviconState(broken, broken)).toBe("fallback");
    expect(resolveTabFaviconState(`  ${broken}  `, broken)).toBe("fallback");
    expect(resolveTabFaviconState(next, broken)).toBe("image");
    expect(resolveTabFaviconState(broken, null)).toBe("image");
    expect(resolveTabFaviconState("", null)).toBe("fallback");
    expect(resolveTabFaviconState("   ", null)).toBe("fallback");
  });

  it("wires all browser and timeline favicon surfaces through BrowserTabFavicon with a globe icon fallback", () => {
    const surfaces = {
      AllWorkspaceSidebar,
      TimelineTaskCard,
      TaskTimelineSidebar,
      TimelineClosedTabs,
      OverlayMruSwitcher,
      TaskLinkPicker,
    };
    for (const [name, src] of Object.entries(surfaces)) {
      expect(src, name).toContain("<BrowserTabFavicon");
      expect(src, name).not.toContain("<img");
    }

    expect(tabFavicon).toContain("{#key normalizedSrc}");
    expect(tabFavicon).toContain("onerror=");
    expect(tabFavicon).toContain('<Icon name="globe"');
  });
});
