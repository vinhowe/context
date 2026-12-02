import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  Menu: { buildFromTemplate: vi.fn() },
  MenuItem: vi.fn(),
  systemPreferences: { askForMediaAccess: vi.fn() },
}));

const { DEFAULT_BROWSER_URL, nextZoom, normalizeBrowserUrl } = await import("./helpers.js");

describe("browser URL and zoom helpers", () => {
  it("normalizes empty, schemed, domain, and search inputs", () => {
    expect(normalizeBrowserUrl("   ")).toBe(DEFAULT_BROWSER_URL);
    expect(normalizeBrowserUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(normalizeBrowserUrl("chrome-extension://abc/popup.html")).toBe("chrome-extension://abc/popup.html");
    expect(normalizeBrowserUrl("github.com/login")).toBe("https://github.com/login");
    expect(normalizeBrowserUrl("electron passkeys")).toBe("https://www.google.com/search?q=electron%20passkeys");
  });

  it("steps zoom levels up, down, and back to reset", () => {
    expect(nextZoom(1, "in")).toBe(1.1);
    expect(nextZoom(1, "out")).toBe(0.9);
    expect(nextZoom(1.75, "reset")).toBe(1);
    expect(nextZoom(3, "in")).toBe(3);
    expect(nextZoom(0.5, "out")).toBe(0.5);
  });
});
