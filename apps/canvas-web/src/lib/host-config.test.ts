import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  canvasApiUrl,
  canvasFallbackFontUrl,
  canvasFontUrl,
  canvasWsUrl,
  getCanvasHostConfig,
  hasNonSameOriginWsOverride,
  resetCanvasHostConfig,
  setCanvasHostConfig,
} from "./host-config.ts";
import { buildSnapshotUrl } from "./sync-hydrate.ts";

void describe("CanvasHostConfig", () => {
  afterEach(() => {
    resetCanvasHostConfig();
  });

  void it("defaults to same-origin relative paths and URL syncing", () => {
    assert.deepEqual(getCanvasHostConfig(), {
      apiBaseUrl: "",
      wsBaseUrl: null,
      fontsBaseUrl: "/assets/fonts",
      fallbackFontsBaseUrl: "/assets/fallback-fonts",
      syncUrl: true,
      initialBoardId: "home",
      embedded: false,
      liveFrames: null,
      paletteHost: null,
    });
    assert.equal(canvasApiUrl("/api/boards"), "/api/boards");
    assert.equal(canvasFontUrl("Inter-Regular.ttf"), "/assets/fonts/Inter-Regular.ttf");
    assert.equal(
      canvasFallbackFontUrl("DroidSansFallbackFull.ttf"),
      "/assets/fallback-fonts/DroidSansFallbackFull.ttf",
    );
    assert.equal(
      canvasWsUrl("home", false, { protocol: "https:", host: "canvas-dev.tailnet.ts.net", search: "" }),
      "wss://canvas-dev.tailnet.ts.net/ws/board/home",
    );
  });

  void it("resolves custom Electron proxy, WebSocket, and font base URLs cleanly", () => {
    setCanvasHostConfig({
      apiBaseUrl: "/canvas-proxy/",
      wsBaseUrl: "wss://canvas-dev.tailnet.ts.net/",
      fontsBaseUrl: "/assets/fonts/",
      fallbackFontsBaseUrl: "/assets/fallback-fonts/",
      syncUrl: false,
      initialBoardId: "brd_123",
      embedded: true,
    });
    assert.equal(canvasApiUrl("/api/boards"), "/canvas-proxy/api/boards");
    assert.equal(canvasApiUrl("api/blobs"), "/canvas-proxy/api/blobs");
    assert.equal(buildSnapshotUrl("brd_123", false), "/canvas-proxy/api/snapshot/brd_123");
    assert.equal(canvasFontUrl("KaTeX_Main-Regular.ttf"), "/assets/fonts/KaTeX_Main-Regular.ttf");
    assert.equal(
      canvasFallbackFontUrl("NotoSansArabic-Regular.ttf"),
      "/assets/fallback-fonts/NotoSansArabic-Regular.ttf",
    );
    assert.equal(
      canvasWsUrl("brd_123", false, { protocol: "app:", host: "sidebar", search: "" }),
      "wss://canvas-dev.tailnet.ts.net/ws/board/brd_123",
    );
    assert.equal(getCanvasHostConfig().syncUrl, false);
    assert.equal(getCanvasHostConfig().initialBoardId, "brd_123");
    assert.equal(getCanvasHostConfig().embedded, true);
  });

  void it("gates ?server= override to loopback/same-origin outside dev and flags non-same-origin overrides", () => {
    const prodLoc = { protocol: "https:", host: "canvas-dev.tailnet.ts.net", search: "?server=wss://evil.example" };
    assert.equal(canvasWsUrl("home", false, prodLoc, false), "wss://canvas-dev.tailnet.ts.net/ws/board/home");
    assert.equal(hasNonSameOriginWsOverride(prodLoc, false), false);

    const loopbackLoc = {
      protocol: "https:",
      host: "canvas-dev.tailnet.ts.net",
      search: "?server=ws://127.0.0.1:4511",
    };
    assert.equal(canvasWsUrl("home", false, loopbackLoc, false), "ws://127.0.0.1:4511/ws/board/home");
    assert.equal(hasNonSameOriginWsOverride(loopbackLoc, false), true);

    const sameHostLoc = {
      protocol: "https:",
      host: "canvas-dev.tailnet.ts.net",
      search: "?server=wss://canvas-dev.tailnet.ts.net",
    };
    assert.equal(canvasWsUrl("home", false, sameHostLoc, false), "wss://canvas-dev.tailnet.ts.net/ws/board/home");
    assert.equal(hasNonSameOriginWsOverride(sameHostLoc, false), false);

    const devLoc = { protocol: "http:", host: "localhost:5173", search: "?server=wss://remote.example" };
    assert.equal(canvasWsUrl("home", false, devLoc, true), "wss://remote.example/ws/board/home");
    assert.equal(hasNonSameOriginWsOverride(devLoc, true), true);

    assert.equal(canvasWsUrl("home", true, loopbackLoc, true), "wss://canvas-dev.tailnet.ts.net/ws/board/home");
  });
});
