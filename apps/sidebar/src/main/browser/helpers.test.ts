import { describe, expect, it } from "vitest";
import {
  buildLoadErrorUrl,
  DEFAULT_BROWSER_URL,
  formatPopupTitle,
  isExternalUrl,
  nextZoom,
  normalizeBrowserUrl,
} from "./helpers.js";

describe("browser URL, popup, external scheme, and zoom helpers", () => {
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
    expect(formatPopupTitle("https://accounts.google.com/o/oauth2", "Sign in")).toBe("accounts.google.com: Sign in");
    expect(formatPopupTitle("http://localhost:3000/auth", "Login")).toBe("http://localhost:3000: Login");
  });

  it("identifies safe external app schemes while blocking web, internal, and dangerous schemes", () => {
    expect(isExternalUrl("mailto:hi@example.com")).toBe(true);
    expect(isExternalUrl("figma://file/abc")).toBe(true);
    expect(isExternalUrl("linear://issue/ENG-1")).toBe(true);
    expect(isExternalUrl("spotify:track:123")).toBe(true);
    expect(isExternalUrl("obsidian://open?vault=notes")).toBe(true);

    expect(isExternalUrl("https://example.com")).toBe(false);
    expect(isExternalUrl("http://localhost:3000")).toBe(false);
    expect(isExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isExternalUrl("data:text/html,hi")).toBe(false);
    expect(isExternalUrl("blob:https://example.com/1")).toBe(false);
    expect(isExternalUrl("chrome-extension://abc/popup.html")).toBe(false);
    expect(isExternalUrl("view-source:https://example.com")).toBe(false);
  });

  it("builds a theme-aware load error data URL with explicit root backgrounds", () => {
    const url = buildLoadErrorUrl("https://bad.local", -105, "ERR_NAME_NOT_RESOLVED");
    expect(url.startsWith("data:text/html")).toBe(true);
    const decoded = decodeURIComponent(url);
    expect(decoded).toContain("ERR_NAME_NOT_RESOLVED");
    expect(decoded).toContain(":root{color-scheme:light dark}");
    expect(decoded).toContain("html,body{background:#fafafa;color:#171717}");
    expect(decoded).toContain("@media(prefers-color-scheme:dark)");
    expect(decoded).toContain("html,body{background:#141414;color:#e5e5e5}");
  });

  it("steps zoom levels up, down, and back to reset", () => {
    expect(nextZoom(1, "in")).toBe(1.1);
    expect(nextZoom(1, "out")).toBe(0.9);
    expect(nextZoom(1.75, "reset")).toBe(1);
    expect(nextZoom(3, "in")).toBe(3);
    expect(nextZoom(0.5, "out")).toBe(0.5);
  });
});
