import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computePaddedOverlayRect,
  OMNIBOX_SHADOW_INSET,
  type ContextOverlayEvent,
  type ContextOverlayUpdate,
} from "$shared/context-overlay";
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
      bounds: computePaddedOverlayRect({ x: 100, y: 40, width: 420, height: 180 }, OMNIBOX_SHADOW_INSET).bounds,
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
      bounds: computePaddedOverlayRect({ x: 0, y: 0, width: 300, height: 120 }, OMNIBOX_SHADOW_INSET).bounds,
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

  it("isolates shared slot ownership across split-pane claimSlot handles", () => {
    const sent: ContextOverlayUpdate[] = [];
    const listener = { emit: null as ((event: ContextOverlayEvent) => void) | null };
    globalThis.window = {
      sidebar: {
        contextOverlayUpdate: (update: ContextOverlayUpdate) => sent.push(structuredClone(update)),
        onContextOverlayEvent: (cb: (event: ContextOverlayEvent) => void) => {
          listener.emit = cb;
          return () => {
            listener.emit = null;
          };
        },
      },
    } as unknown as Window & typeof globalThis;

    const client = new ContextOverlayClient();
    const stop = client.connect();
    const paneA = client.claimSlot("find");
    const paneB = client.claimSlot("find");
    const eventsA = vi.fn();
    const eventsB = vi.fn();
    const stopA = paneA.onEvent("find", eventsA);
    const stopB = paneB.onEvent("find", eventsB);

    const makeSpec = (query: string) => ({
      focus: true as const,
      bounds: computePaddedOverlayRect({ x: 20, y: 20, width: 240, height: 42 }).bounds,
      surface: {
        kind: "find" as const,
        query,
        activeMatchOrdinal: 1,
        matches: 3,
        focusSeq: 1,
        padLeft: 20,
        padTop: 12,
        width: 240,
      },
    });

    paneA.set(makeSpec("alpha"));
    expect(paneA.isOwner()).toBe(true);
    expect(paneB.isOwner()).toBe(false);

    // Inactive pane B clearing its handle must not clobber active pane A's slot.
    paneB.clear();
    expect(paneA.isOwner()).toBe(true);
    expect(sent).toHaveLength(1);

    // Overlay events route exclusively to the current slot owner.
    listener.emit?.({ target: "find", type: "query", text: "alpha2" });
    expect(eventsA).toHaveBeenCalledTimes(1);
    expect(eventsB).not.toHaveBeenCalled();

    // Pane B taking ownership transfers events and makes pane A's clear a no-op.
    paneB.set(makeSpec("beta"));
    expect(paneA.isOwner()).toBe(false);
    expect(paneB.isOwner()).toBe(true);
    paneA.clear();
    expect(paneB.isOwner()).toBe(true);

    listener.emit?.({ target: "find", type: "close" });
    expect(eventsA).toHaveBeenCalledTimes(1);
    expect(eventsB).toHaveBeenCalledTimes(1);

    paneB.clear();
    expect(paneB.isOwner()).toBe(false);
    expect(sent.at(-1)?.surface.kind).toBe("none");

    stopA();
    stopB();
    stop();
  });
});
