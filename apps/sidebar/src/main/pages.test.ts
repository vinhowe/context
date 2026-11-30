import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  net: { fetch: vi.fn() },
  protocol: { handle: vi.fn() },
}));

const { canvasProxyTarget } = await import("./pages");

describe("canvasProxyTarget", () => {
  it("maps /canvas-proxy/api/* and /canvas-proxy/health to the upstream Canvas server", () => {
    expect(canvasProxyTarget("/canvas-proxy/api/boards", "?limit=20", "https://canvas-dev.example.test/")).toBe(
      "https://canvas-dev.example.test/api/boards?limit=20",
    );
    expect(canvasProxyTarget("/canvas-proxy/health", "", "https://canvas-dev.example.test")).toBe(
      "https://canvas-dev.example.test/health",
    );
  });

  it("rejects non-API paths and unconfigured upstream servers", () => {
    expect(canvasProxyTarget("/canvas-proxy/index.html", "", "https://canvas-dev.example.test")).toBeNull();
    expect(canvasProxyTarget("/canvas-proxy/../etc/passwd", "", "https://canvas-dev.example.test")).toBeNull();
    expect(canvasProxyTarget("/assets/fonts/Inter.ttf", "", "https://canvas-dev.example.test")).toBeNull();
    expect(canvasProxyTarget("/canvas-proxy/api/boards", "", "")).toBeNull();
  });
});
