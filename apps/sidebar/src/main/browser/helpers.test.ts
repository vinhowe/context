import { describe, expect, it } from "vitest";
import {
  buildLoadErrorUrl,
  chromeUserAgent,
  DEFAULT_BROWSER_URL,
  firefoxUserAgent,
  formatPopupTitle,
  isExternalUrl,
  isGoogleAuthUrl,
  nextZoom,
  normalizeBrowserUrl,
  reducedChromeVersion,
  sanitizeBrowserRequestHeaders,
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

  it("formats a reduced Chrome User-Agent string without unreduced build numbers", () => {
    expect(reducedChromeVersion("156.0.7890.42")).toBe("156.0.0.0");
    expect(reducedChromeVersion("")).toBe("156.0.0.0");
    expect(chromeUserAgent("156.0.7890.42", "darwin")).toBe(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36",
    );
    expect(chromeUserAgent("156.0.7890.42", "linux")).toBe(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36",
    );
  });

  it("scrubs leaked Electron/Context tokens from UA and Client Hint headers only when present", () => {
    const fallback = chromeUserAgent("156.0.7890.42", "darwin");
    expect(
      sanitizeBrowserRequestHeaders(
        {
          "User-Agent": fallback,
          "Sec-CH-UA": '"Chromium";v="156", "Not;A=Brand";v="24"',
        },
        fallback,
      ),
    ).toBeNull();

    expect(
      sanitizeBrowserRequestHeaders(
        {
          "User-Agent": "Mozilla/5.0 Context/0.0.0 Chrome/156.0.7890.42 Electron/45.5.0 Safari/537.36",
          "Sec-CH-UA": '"Electron";v="45", "Chromium";v="156", "Not;A=Brand";v="24"',
          "Sec-CH-UA-Full-Version-List": '"Context";v="0.0.0", "Chromium";v="156.0.7890.42"',
        },
        fallback,
        "https://github.com/login",
      ),
    ).toEqual({
      "User-Agent": fallback,
      "Sec-CH-UA": '"Chromium";v="156", "Not;A=Brand";v="24"',
      "Sec-CH-UA-Full-Version-List": '"Chromium";v="156.0.7890.42"',
    });
  });

  it("keeps consistent Firefox UA without Sec-CH-UA* across Google properties except Chrome Web Store", () => {
    expect(isGoogleAuthUrl("https://accounts.google.com/v3/signin/identifier")).toBe(true);
    expect(isGoogleAuthUrl("https://mail.google.com/mail/u/0/")).toBe(true);
    expect(isGoogleAuthUrl("https://drive.google.com/drive/my-drive")).toBe(true);
    expect(isGoogleAuthUrl("https://accounts.youtube.com/accounts/CheckConnection")).toBe(true);
    expect(isGoogleAuthUrl("https://chromewebstore.google.com/detail/bitwarden/abc")).toBe(false);
    expect(isGoogleAuthUrl("https://github.com/")).toBe(false);
    expect(isGoogleAuthUrl("http://accounts.google.com/")).toBe(false);

    const chromeUa = chromeUserAgent("156.0.7890.42", "darwin");
    const fxUa = firefoxUserAgent("darwin");
    expect(fxUa).toContain("Firefox/");
    expect(
      sanitizeBrowserRequestHeaders(
        {
          "User-Agent": chromeUa,
          "Sec-CH-UA": '"Chromium";v="156", "Not:A-Brand";v="8"',
          "Sec-CH-UA-Platform": '"macOS"',
          "Sec-CH-UA-Mobile": "?0",
          Accept: "text/html",
        },
        chromeUa,
        "https://accounts.google.com/v3/signin/identifier",
        fxUa,
      ),
    ).toEqual({
      "User-Agent": fxUa,
      Accept: "text/html",
    });
  });
});
