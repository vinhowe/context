import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextOverlayUpdate } from "$shared/context-overlay";
import { toPlainClone } from "../ipc";
import { ContextOverlayClient } from "./client";

describe("ContextOverlayClient", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it("unwraps nested Proxy objects (e.g. Svelte 5 $state) so contextBridge structuredClone succeeds", () => {
    const sent: ContextOverlayUpdate[] = [];
    globalThis.window = {
      sidebar: {
        contextOverlayUpdate: (update: ContextOverlayUpdate) => {
          // Simulate Electron contextBridge structured-clone enforcement.
          sent.push(structuredClone(update));
        },
        onContextOverlayEvent: () => () => undefined,
      },
    } as unknown as Window & typeof globalThis;

    const proxyAnchor = new Proxy({ x: 120, y: 44, width: 400, height: 0 }, {});
    const proxyFocus = new Proxy({ seq: 1, target: "input" as const, caret: "end" as const }, {});
    const proxyPositions = new Proxy([0, 2, 5], {});

    const client = new ContextOverlayClient();
    client.quickSwitcherBridge.update({
      query: "out",
      querySeq: 1,
      vimMode: "insert",
      pendingText: "",
      selected: 0,
      grouped: false,
      currentKey: null,
      destination: { hasHost: false, current: null, relevant: false },
      rows: [
        {
          section: "commands",
          key: "outliner:cmd:help",
          positions: proxyPositions,
          disabled: false,
          item: {
            kind: "command",
            key: "outliner:cmd:help",
            title: "Keyboard shortcuts",
            surface: "Outliner",
          },
        },
      ],
      focusRequest: proxyFocus,
    });

    client.setSlot("omnibox", {
      focus: false,
      bounds: { kind: "rect", x: 100, y: 40, width: 420, height: 180 },
      surface: {
        kind: "omnibox",
        anchor: proxyAnchor,
        typedPrefix: "git",
        selectedIndex: 0,
        items: [],
      },
    });

    // QuickSwitcher outranks omnibox; both survived structuredClone cleanly.
    expect(sent).toHaveLength(2);
    expect(sent[0]?.surface.kind).toBe("quick-switcher");
    if (sent[0]?.surface.kind === "quick-switcher") {
      expect(sent[0].surface.snapshot.focusRequest).toEqual({ seq: 1, target: "input", caret: "end" });
      expect(sent[0].surface.snapshot.rows[0]?.positions).toEqual([0, 2, 5]);
    }
    expect(toPlainClone(proxyAnchor)).toEqual({ x: 120, y: 44, width: 400, height: 0 });
  });

  it("enforces slot priority (mru > quick-switcher > omnibox) and emits none when cleared", () => {
    const sent: ContextOverlayUpdate[] = [];
    globalThis.window = {
      sidebar: {
        contextOverlayUpdate: (update: ContextOverlayUpdate) => sent.push(structuredClone(update)),
        onContextOverlayEvent: () => () => undefined,
      },
    } as unknown as Window & typeof globalThis;

    const client = new ContextOverlayClient();
    const stop = client.connect();
    const mruHandler = vi.fn();
    client.onEvent("mru-tasks", mruHandler);

    client.setSlot("omnibox", {
      focus: false,
      bounds: { kind: "rect", x: 0, y: 0, width: 300, height: 120 },
      surface: {
        kind: "omnibox",
        anchor: { x: 0, y: 0, width: 300, height: 0 },
        typedPrefix: "",
        selectedIndex: 0,
        items: [],
      },
    });
    client.setSlot("mru", {
      focus: true,
      bounds: { kind: "full" },
      surface: { kind: "mru-tasks", selectedIndex: 0, tasks: [] },
    });
    client.setSlot("mru", null);
    client.setSlot("omnibox", null);
    stop();

    expect(sent.map((u) => u.surface.kind)).toEqual(["omnibox", "mru-tasks", "omnibox", "none", "none"]);
  });
});
