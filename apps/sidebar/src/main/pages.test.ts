import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  net: { fetch: vi.fn() },
  protocol: { handle: vi.fn() },
}));

const { canvasProxyTarget, createWidgetSandboxResponse, isAllowedWidgetSubframeNav, WIDGET_SANDBOX_CSP } =
  await import("./pages");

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
