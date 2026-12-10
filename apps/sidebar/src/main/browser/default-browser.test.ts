import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: new EventEmitter(),
}));

const {
  ExternalUrlRouter,
  extractArgvOpenTargets,
  isDefaultWebBrowser,
  parseExternalHtmlFile,
  parseExternalWebUrl,
  setAsDefaultWebBrowser,
} = await import("./default-browser.js");

afterEach(() => {
  delete (globalThis as { __contextEarlyLinks?: unknown }).__contextEarlyLinks;
});

describe("default browser helpers and external URL router", () => {
  it("validates http(s) URLs and rejects non-web or dangerous schemes", () => {
    expect(parseExternalWebUrl("https://example.com/path?a=1#h")).toBe("https://example.com/path?a=1#h");
    expect(parseExternalWebUrl("  http://localhost:3000/test  ")).toBe("http://localhost:3000/test");
    expect(parseExternalWebUrl("javascript:alert(1)")).toBeNull();
    expect(parseExternalWebUrl("file:///etc/passwd")).toBeNull();
    expect(parseExternalWebUrl("data:text/html,hi")).toBeNull();
    expect(parseExternalWebUrl("mailto:hi@example.com")).toBeNull();
    expect(parseExternalWebUrl("not a url")).toBeNull();
  });

  it("converts local HTML file paths to file:// URLs and rejects other file types", () => {
    expect(parseExternalHtmlFile("/tmp/index.html")).toBe("file:///tmp/index.html");
    expect(parseExternalHtmlFile("/tmp/page.XHTML")).toBe("file:///tmp/page.XHTML");
    expect(parseExternalHtmlFile("/tmp/notes.txt")).toBeNull();
    expect(parseExternalHtmlFile("/tmp/script.js")).toBeNull();
    expect(parseExternalHtmlFile("   ")).toBeNull();
  });

  it("extracts only http(s) URLs from argv while ignoring flags and app paths", () => {
    expect(
      extractArgvOpenTargets([
        ".",
        "--remote-debugging-port=9334",
        "https://openai.com",
        "/Users/user/dev/note-agent/apps/sidebar",
        "http://127.0.0.1:4511/board",
        "javascript:void(0)",
      ]),
    ).toEqual(["https://openai.com/", "http://127.0.0.1:4511/board"]);
  });

  it("buffers bootstrap, initial argv, open-url, and open-file events until attached, then routes live", () => {
    (globalThis as { __contextEarlyLinks?: unknown }).__contextEarlyLinks = {
      drain: () => ({
        urls: ["https://boot.example.com", "javascript:bad"],
        files: ["/tmp/early.html", "/tmp/ignore.md"],
      }),
    };
    const emitter = new EventEmitter();
    const router = new ExternalUrlRouter(emitter as never, [".", "https://argv.example.com/page"]);

    const preventUrl = vi.fn();
    emitter.emit("open-url", { preventDefault: preventUrl }, "https://pre-ready.example.com");
    expect(preventUrl).toHaveBeenCalledTimes(1);

    const preventBad = vi.fn();
    emitter.emit("open-url", { preventDefault: preventBad }, "mailto:nope@example.com");
    expect(preventBad).not.toHaveBeenCalled();

    const preventFile = vi.fn();
    emitter.emit("open-file", { preventDefault: preventFile }, "/tmp/doc.htm");
    expect(preventFile).toHaveBeenCalledTimes(1);

    const opened: string[] = [];
    router.attach((url) => opened.push(url));
    expect(opened).toEqual([
      "https://boot.example.com/",
      "file:///tmp/early.html",
      "https://argv.example.com/page",
      "https://pre-ready.example.com/",
      "file:///tmp/doc.htm",
    ]);

    const preventLive = vi.fn();
    emitter.emit("open-url", { preventDefault: preventLive }, "https://live.example.com");
    expect(preventLive).toHaveBeenCalledTimes(1);
    expect(opened.at(-1)).toBe("https://live.example.com/");

    expect(router.handleSecondInstance(["--flag", "."])).toBe(false);
    expect(router.handleSecondInstance(["Electron", "https://second.example.com"])).toBe(true);
    expect(opened.at(-1)).toBe("https://second.example.com/");
  });

  it("checks and registers http/https default protocol handlers", () => {
    const protocols = new Set<string>();
    const client = {
      isDefaultProtocolClient: (p: string) => protocols.has(p),
      setAsDefaultProtocolClient: (p: string) => {
        protocols.add(p);
        return true;
      },
    };
    expect(isDefaultWebBrowser(client)).toBe(false);
    const res = setAsDefaultWebBrowser(client);
    expect(res).toEqual({ ok: true, isDefault: true });
    expect(isDefaultWebBrowser(client)).toBe(true);

    const failingClient = {
      isDefaultProtocolClient: () => false,
      setAsDefaultProtocolClient: () => false,
    };
    expect(setAsDefaultWebBrowser(failingClient).ok).toBe(false);
  });
});
