import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

const netFetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
let protocolHandler: ((req: Request) => Response | Promise<Response>) | null = null;
const protocolHandleMock = vi.fn((_scheme: string, handler: (req: Request) => Response | Promise<Response>) => {
  protocolHandler = handler;
});

vi.mock("electron", () => ({
  net: { fetch: netFetchMock },
  protocol: { handle: protocolHandleMock },
}));

const {
  APP_SHELL_CSP,
  canvasProxyTarget,
  createWidgetSandboxResponse,
  guardWidgetSubframeNavigations,
  isAllowedSubframeNavigation,
  isAllowedWidgetSubframeNav,
  servePages,
  WIDGET_SANDBOX_CSP,
} = await import("./pages");

describe("APP_SHELL_CSP and index.html parity", () => {
  it("keeps index.html meta CSP in sync with APP_SHELL_CSP and allows T3 frame/media subresources", () => {
    const html = readFileSync(resolve(import.meta.dirname, "../renderer/index.html"), "utf8");
    const match = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html);
    expect(match?.[1]).toBe(APP_SHELL_CSP);
    expect(APP_SHELL_CSP).toContain("frame-src 'self' blob: http: https:");
    expect(APP_SHELL_CSP).toContain("media-src 'self' asset: data: blob: http: https:");
    expect(APP_SHELL_CSP).toContain("worker-src 'self' blob:");
    expect(APP_SHELL_CSP).toContain("object-src 'self' blob: http: https:");
    expect(APP_SHELL_CSP).toContain("form-action 'self'");
  });
});

describe("servePages CSP headers", () => {
  beforeEach(() => {
    netFetchMock.mockReset();
    protocolHandleMock.mockClear();
    protocolHandler = null;
  });

  it("attaches APP_SHELL_CSP to renderer assets, keeps WIDGET_SANDBOX_CSP on sandbox, and leaves canvas-proxy untouched", async () => {
    servePages("/app/out/main", "https://canvas.example");
    expect(protocolHandler).not.toBeNull();
    if (!protocolHandler) return;

    netFetchMock.mockResolvedValueOnce(
      new Response("<!doctype html><html></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
    const appRes = await protocolHandler(new Request("app://sidebar/index.html"));
    expect(appRes.headers.get("content-security-policy")).toBe(APP_SHELL_CSP);

    const sandboxRes = await protocolHandler(new Request("app://sidebar/__widget-sandbox.html?s=1"));
    expect(sandboxRes.headers.get("content-security-policy")).toBe(WIDGET_SANDBOX_CSP);

    netFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const proxyRes = await protocolHandler(new Request("app://sidebar/canvas-proxy/health"));
    expect(proxyRes.headers.get("content-type")).toBe("application/json");
    expect(proxyRes.headers.get("content-security-policy")).toBeNull();
  });
});

describe("createWidgetSandboxResponse", () => {
  it("returns an isolated HTML shell with widget-only CSP headers", async () => {
    const res = createWidgetSandboxResponse();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toBe(WIDGET_SANDBOX_CSP);
    const body = await res.text();
    expect(body).toContain("widgetHostReady");
    expect(body).toContain("renderWidgetSrcdoc");
  });
});

describe("canvasProxyTarget", () => {
  it("maps /canvas-proxy/api/* and /canvas-proxy/health to the upstream Canvas server", () => {
    expect(canvasProxyTarget("/canvas-proxy/api/boards", "?limit=20", "https://canvas-dev.tailnet.ts.net/")).toBe(
      "https://canvas-dev.tailnet.ts.net/api/boards?limit=20",
    );
    expect(canvasProxyTarget("/canvas-proxy/health", "", "https://canvas-dev.tailnet.ts.net")).toBe(
      "https://canvas-dev.tailnet.ts.net/health",
    );
  });

  it("rejects non-API paths and unconfigured upstream servers", () => {
    expect(canvasProxyTarget("/canvas-proxy/index.html", "", "https://canvas-dev.tailnet.ts.net")).toBeNull();
    expect(canvasProxyTarget("/canvas-proxy/../etc/passwd", "", "https://canvas-dev.tailnet.ts.net")).toBeNull();
    expect(canvasProxyTarget("/assets/fonts/Inter.ttf", "", "https://canvas-dev.tailnet.ts.net")).toBeNull();
    expect(canvasProxyTarget("/canvas-proxy/api/boards", "", "")).toBeNull();
  });
});

describe("isAllowedWidgetSubframeNav", () => {
  it("allows about:blank, about:srcdoc, and same-origin /__widget-sandbox.html only", () => {
    const appPage = "app://sidebar/index.html";
    expect(isAllowedWidgetSubframeNav("about:blank", appPage)).toBe(true);
    expect(isAllowedWidgetSubframeNav("about:srcdoc", appPage)).toBe(true);
    expect(isAllowedWidgetSubframeNav("app://sidebar/__widget-sandbox.html?s=3", appPage)).toBe(true);
    expect(isAllowedWidgetSubframeNav("https://evil.example/leak?x=1", appPage)).toBe(false);
    expect(isAllowedWidgetSubframeNav("http://127.0.0.1:9430/api/boards", appPage)).toBe(false);
    expect(isAllowedWidgetSubframeNav("app://sidebar/index.html", appPage)).toBe(false);
    expect(isAllowedWidgetSubframeNav("app://other/__widget-sandbox.html", appPage)).toBe(false);
    expect(isAllowedWidgetSubframeNav("javascript:alert(1)", appPage)).toBe(false);
  });
});

describe("isAllowedSubframeNavigation and guardWidgetSubframeNavigations", () => {
  const appPage = "app://sidebar/index.html";
  const mainFrame = { url: "app://sidebar/index.html#context", parent: null };
  const widgetFrame = { url: "app://sidebar/__widget-sandbox.html?s=1", parent: mainFrame };
  const nestedWidgetChild = { url: "about:blank", parent: widgetFrame };
  const htmlRenderFrame = { url: "about:blank", parent: mainFrame };

  it("blocks widget sandbox frames (and nested children or widget-initiated navigations) from escaping to HTTP/HTTPS/blob", () => {
    for (const url of [
      "https://evil.example/leak",
      "http://127.0.0.1:3773/attachments/abc",
      "blob:https://evil.example/123",
      "app://sidebar/index.html",
    ]) {
      expect(
        isAllowedSubframeNavigation({
          url,
          frame: widgetFrame,
          initiator: widgetFrame,
          appPageUrl: appPage,
          allowHttpSubframes: true,
        }),
      ).toBe(false);
      expect(
        isAllowedSubframeNavigation({
          url,
          frame: nestedWidgetChild,
          initiator: nestedWidgetChild,
          appPageUrl: appPage,
          allowHttpSubframes: true,
        }),
      ).toBe(false);
      expect(
        isAllowedSubframeNavigation({
          url,
          frame: htmlRenderFrame,
          initiator: widgetFrame,
          appPageUrl: appPage,
          allowHttpSubframes: true,
        }),
      ).toBe(false);
    }
    expect(
      isAllowedSubframeNavigation({
        url: "app://sidebar/__widget-sandbox.html?s=2",
        frame: widgetFrame,
        initiator: widgetFrame,
        appPageUrl: appPage,
        allowHttpSubframes: true,
      }),
    ).toBe(true);
  });

  it("allows ContextWindow non-widget subframes to load http:, https:, and blob: URLs", () => {
    for (const url of [
      "http://127.0.0.1:3773/attachments/att_123/chart.html#theme=dark",
      "https://t3.tailnet.ts.net/attachments/att_456/preview.html",
      "blob:http://127.0.0.1:3773/550e8400-e29b-41d4-a716-446655440000",
      "about:blank",
      "about:srcdoc",
      "app://sidebar/__widget-sandbox.html?s=4",
    ]) {
      expect(
        isAllowedSubframeNavigation({
          url,
          frame: htmlRenderFrame,
          initiator: mainFrame,
          appPageUrl: appPage,
          allowHttpSubframes: true,
        }),
      ).toBe(true);
    }
  });

  it("blocks dangerous schemes and recursive framing of the app shell even in ContextWindow", () => {
    for (const url of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>",
      "vscode://file/etc/passwd",
      "app://sidebar/index.html",
      "app://sidebar/index.html#context",
    ]) {
      expect(
        isAllowedSubframeNavigation({
          url,
          frame: htmlRenderFrame,
          initiator: mainFrame,
          appPageUrl: appPage,
          allowHttpSubframes: true,
        }),
      ).toBe(false);
    }
    // Also blocks recursive framing of dev Vite server origin while still allowing T3 on another port.
    expect(
      isAllowedSubframeNavigation({
        url: "http://localhost:5173/index.html",
        frame: htmlRenderFrame,
        initiator: mainFrame,
        appPageUrl: "http://localhost:5173/index.html",
        allowHttpSubframes: true,
      }),
    ).toBe(false);
    expect(
      isAllowedSubframeNavigation({
        url: "http://127.0.0.1:3773/attachments/att_1/doc.html",
        frame: htmlRenderFrame,
        initiator: mainFrame,
        appPageUrl: "http://localhost:5173/index.html",
        allowHttpSubframes: true,
      }),
    ).toBe(true);
  });

  it("keeps strict mode (SidebarWindow) blocking http(s) subframes", () => {
    expect(
      isAllowedSubframeNavigation({
        url: "http://127.0.0.1:3773/attachments/att_1/doc.html",
        frame: htmlRenderFrame,
        initiator: mainFrame,
        appPageUrl: appPage,
        allowHttpSubframes: false,
      }),
    ).toBe(false);
  });

  it("wires will-frame-navigate on WebContents to enforce allowHttpSubframes and widget isolation", () => {
    const wc = new EventEmitter() as unknown as WebContents;
    guardWidgetSubframeNavigations(wc, appPage, { allowHttpSubframes: true });

    const allowedPrevent = vi.fn();
    wc.emit("will-frame-navigate", {
      isMainFrame: false,
      url: "http://127.0.0.1:3773/attachments/att_1/chart.html",
      frame: htmlRenderFrame,
      initiator: mainFrame,
      preventDefault: allowedPrevent,
    });
    expect(allowedPrevent).not.toHaveBeenCalled();

    const widgetEscapePrevent = vi.fn();
    wc.emit("will-frame-navigate", {
      isMainFrame: false,
      url: "http://127.0.0.1:3773/attachments/att_1/chart.html",
      frame: widgetFrame,
      initiator: widgetFrame,
      preventDefault: widgetEscapePrevent,
    });
    expect(widgetEscapePrevent).toHaveBeenCalledTimes(1);

    const dangerousPrevent = vi.fn();
    wc.emit("will-frame-navigate", {
      isMainFrame: false,
      url: "javascript:alert(1)",
      frame: htmlRenderFrame,
      initiator: mainFrame,
      preventDefault: dangerousPrevent,
    });
    expect(dangerousPrevent).toHaveBeenCalledTimes(1);
  });
});
