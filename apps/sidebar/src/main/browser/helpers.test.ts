import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  Menu: { buildFromTemplate: vi.fn() },
  MenuItem: vi.fn(),
}));

const { buildLoadErrorUrl, DEFAULT_BROWSER_URL, formatPopupTitle, nextZoom, normalizeBrowserUrl } =
  await import("./helpers.js");

describe("browser URL, popup, and zoom helpers", () => {
  it("normalizes empty, localhost:port, schemed, domain, and search inputs", () => {
    expect(normalizeBrowserUrl("   ")).toBe(DEFAULT_BROWSER_URL);
    expect(normalizeBrowserUrl("localhost:3000")).toBe("http://localhost:3000");
    expect(normalizeBrowserUrl("localhost:3000/api")).toBe("http://localhost:3000/api");
    expect(normalizeBrowserUrl("127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(normalizeBrowserUrl("neutron:9330/sync")).toBe("http://neutron:9330/sync");
    expect(normalizeBrowserUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(normalizeBrowserUrl("chrome-extension://abc/popup.html")).toBe("chrome-extension://abc/popup.html");
    expect(normalizeBrowserUrl("github.com/login")).toBe("https://github.com/login");
    expect(normalizeBrowserUrl("electron passkeys")).toBe("https://www.google.com/search?q=electron%20passkeys");
  });

  it("formats popup titles with origin visibility", () => {
    expect(formatPopupTitle("https://accounts.google.com/o/oauth2", "Sign in")).toBe("accounts.google.com — Sign in");
    expect(formatPopupTitle("http://localhost:3000/auth", "Login")).toBe("http://localhost:3000 — Login");
  });

  it("builds a friendly load error data URL", () => {
    const url = buildLoadErrorUrl("https://bad.local", -105, "ERR_NAME_NOT_RESOLVED");
    expect(url.startsWith("data:text/html")).toBe(true);
    expect(decodeURIComponent(url)).toContain("ERR_NAME_NOT_RESOLVED");
  });

  it("steps zoom levels up, down, and back to reset", () => {
    expect(nextZoom(1, "in")).toBe(1.1);
    expect(nextZoom(1, "out")).toBe(0.9);
    expect(nextZoom(1.75, "reset")).toBe(1);
    expect(nextZoom(3, "in")).toBe(3);
    expect(nextZoom(0.5, "out")).toBe(0.5);
  });
});
