import { afterEach, describe, expect, it, vi } from "vitest";
import { sidebar, toPlainClone } from "./ipc";

describe("renderer IPC boundary ($lib/ipc)", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it("unwraps nested Proxy objects and arrays across both core and browser IPC calls", () => {
    const corePayloads: unknown[] = [];
    const browserPayloads: unknown[] = [];
    globalThis.window = {
      sidebar: {
        contextNotify: (payload: unknown) => {
          corePayloads.push(structuredClone(payload));
        },
        browser: {
          setLayout: (layout: unknown) => {
            browserPayloads.push(structuredClone(layout));
          },
        },
      },
    } as unknown as Window & typeof globalThis;

    const proxiedNotice = new Proxy(
      {
        key: "env:thread",
        title: "Done",
        body: "Finished",
        environmentId: "local",
        threadId: "t1",
      },
      {},
    );
    const proxiedLayout = new Proxy(
      {
        activeId: "tab-1",
        panes: new Proxy(
          [new Proxy({ tabId: "tab-1", rect: new Proxy({ x: 0, y: 0, width: 800, height: 600 }, {}) }, {})],
          {},
        ),
      },
      {},
    );

    sidebar.contextNotify(proxiedNotice);
    sidebar.browser.setLayout(proxiedLayout as never);

    expect(corePayloads).toEqual([
      {
        key: "env:thread",
        title: "Done",
        body: "Finished",
        environmentId: "local",
        threadId: "t1",
      },
    ]);
    expect(browserPayloads).toEqual([
      {
        activeId: "tab-1",
        panes: [{ tabId: "tab-1", rect: { x: 0, y: 0, width: 800, height: 600 } }],
      },
    ]);
  });

  it("preserves Uint8Array binary payloads and Date values nested inside proxied objects", () => {
    const receivedBytes: Uint8Array[] = [];
    globalThis.window = {
      sidebar: {
        storeAsset: (bytes: Uint8Array, ext: string) => {
          receivedBytes.push(structuredClone(bytes));
          return Promise.resolve(`asset.${ext}`);
        },
      },
    } as unknown as Window & typeof globalThis;

    const bytes = new Uint8Array([137, 80, 78, 71]);
    void sidebar.storeAsset(bytes, "png");
    expect(receivedBytes[0]).toBeInstanceOf(Uint8Array);
    expect(Array.from(receivedBytes[0] ?? [])).toEqual([137, 80, 78, 71]);

    const fixedDate = new Date("2026-01-02T03:04:05.000Z");
    const wrapped = new Proxy({ bytes, at: fixedDate, nested: new Proxy({ ok: true }, {}) }, {});
    const cloned = structuredClone(toPlainClone(wrapped));
    expect(cloned.bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(cloned.bytes)).toEqual([137, 80, 78, 71]);
    expect(cloned.at).toBeInstanceOf(Date);
    expect(cloned.at.toISOString()).toBe("2026-01-02T03:04:05.000Z");
    expect(cloned.nested).toEqual({ ok: true });
  });

  it("passes on* listener callbacks through unmodified and preserves their unsubscribe function", () => {
    const unsub = vi.fn();
    let registered: ((payload: string) => void) | null = null;
    globalThis.window = {
      sidebar: {
        onUpdateChanged: (cb: (payload: string) => void) => {
          registered = cb;
          return unsub;
        },
      },
    } as unknown as Window & typeof globalThis;

    const handler = vi.fn();
    const stop = sidebar.onUpdateChanged(handler as never);
    expect(registered).toBe(handler);
    stop();
    expect(unsub).toHaveBeenCalledTimes(1);
  });
});
