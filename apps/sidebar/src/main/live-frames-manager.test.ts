import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface FakeOffscreenWc extends EventEmitter {
  debugger: { isAttached: () => boolean; detach: () => void };
  setZoomMode: (mode: string) => void;
  setFrameRate: (fps: number) => void;
  getTitle: () => string;
  loadURL: (url: string) => Promise<void>;
  reload: () => void;
}

class FakeBrowserWindow extends EventEmitter {
  static instances: FakeBrowserWindow[] = [];
  static nextLoadImpl: ((url: string) => Promise<void>) | null = null;
  destroyed = false;
  readonly webContents: FakeOffscreenWc;

  constructor() {
    super();
    this.webContents = Object.assign(new EventEmitter(), {
      debugger: { isAttached: () => false, detach: () => undefined },
      setZoomMode: () => undefined,
      setFrameRate: () => undefined,
      getTitle: () => "App",
      loadURL: (url: string) =>
        FakeBrowserWindow.nextLoadImpl ? FakeBrowserWindow.nextLoadImpl(url) : Promise.resolve(),
      reload: () => undefined,
    });
    FakeBrowserWindow.instances.push(this);
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("closed");
  }
}

const sharedTextureMock = {
  importSharedTexture: vi.fn(),
  sendSharedTexture: vi.fn(),
};

vi.mock("electron", () => ({
  BrowserWindow: FakeBrowserWindow,
  sharedTexture: sharedTextureMock,
}));

const { LiveFrameManager } = await import("./live-frames.js");

function makeOwner() {
  const sent: { channel: string; payload: unknown }[] = [];
  const owner = Object.assign(new EventEmitter(), {
    destroyed: false,
    mainFrame: {},
    isDestroyed() {
      return this.destroyed;
    },
    send(channel: string, payload: unknown) {
      sent.push({ channel, payload });
    },
  });
  return { owner, sent };
}

describe("LiveFrameManager lifecycle and resource safety", () => {
  beforeEach(() => {
    FakeBrowserWindow.instances = [];
    FakeBrowserWindow.nextLoadImpl = null;
    sharedTextureMock.importSharedTexture.mockReset();
    sharedTextureMock.sendSharedTexture.mockReset();
  });

  it("destroys offscreen BrowserWindows automatically when owner WebContents is destroyed", () => {
    const mgr = new LiveFrameManager();
    const { owner } = makeOwner();
    mgr.syncFrames(owner as unknown as WebContents, [
      { frameId: "f1", url: "http://localhost:5175", width: 800, height: 600, active: true },
    ]);
    const win = FakeBrowserWindow.instances[0]!;
    expect(win.destroyed).toBe(false);

    owner.destroyed = true;
    owner.emit("destroyed");
    expect(win.destroyed).toBe(true);
  });

  it("releases both importedSharedTexture and OffscreenSharedTexture when sendSharedTexture throws synchronously", () => {
    const mgr = new LiveFrameManager();
    const { owner } = makeOwner();
    mgr.syncFrames(owner as unknown as WebContents, [
      { frameId: "f1", url: "http://localhost:5175", width: 800, height: 600, active: true },
    ]);
    const win = FakeBrowserWindow.instances[0]!;

    let importedReleased = 0;
    let sourceReleased = 0;
    sharedTextureMock.importSharedTexture.mockImplementation(
      ({ allReferencesReleased }: { allReferencesReleased: () => void }) => ({
        release: () => {
          importedReleased += 1;
          allReferencesReleased();
        },
      }),
    );
    sharedTextureMock.sendSharedTexture.mockImplementation(() => {
      throw new Error("mainFrame detached");
    });

    win.webContents.emit("paint", {
      texture: {
        textureInfo: {},
        release: () => {
          sourceReleased += 1;
        },
      },
    });
    expect(importedReleased).toBe(1);
    expect(sourceReleased).toBe(1);
    mgr.disposeAll();
  });

  it("ignores stale loadURL rejections after URL switch and reports error status on render-process-gone", async () => {
    let rejectFirst!: (err: unknown) => void;
    let call = 0;
    FakeBrowserWindow.nextLoadImpl = () => {
      call += 1;
      if (call === 1) {
        return new Promise<void>((_res, rej) => {
          rejectFirst = rej;
        });
      }
      return Promise.resolve();
    };

    const mgr = new LiveFrameManager();
    const { owner, sent } = makeOwner();
    mgr.syncFrames(owner as unknown as WebContents, [
      { frameId: "f1", url: "http://localhost:5175/a", width: 800, height: 600, active: true },
    ]);
    mgr.syncFrames(owner as unknown as WebContents, [
      { frameId: "f1", url: "http://localhost:5175/b", width: 800, height: 600, active: true },
    ]);

    rejectFirst(Object.assign(new Error("ERR_ABORTED"), { code: "ERR_ABORTED", errno: -3 }));
    await Promise.resolve();
    await Promise.resolve();

    const phases = sent.map((m) => (m.payload as { phase: string }).phase);
    expect(phases).not.toContain("offline");

    const win = FakeBrowserWindow.instances[0]!;
    win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    const lastPayload = sent.at(-1)?.payload as { phase?: string } | undefined;
    expect(lastPayload?.phase).toBe("error");
    mgr.disposeAll();
  });

  it("blocks stale loadURL rejections after reload, prevents double-detach, and releases late paints after dispose", async () => {
    let rejectInitial!: (err: unknown) => void;
    FakeBrowserWindow.nextLoadImpl = () =>
      new Promise<void>((_res, rej) => {
        rejectInitial = rej;
      });

    const mgr = new LiveFrameManager();
    const { owner, sent } = makeOwner();
    mgr.syncFrames(owner as unknown as WebContents, [
      { frameId: "f1", url: "http://localhost:5175/a", width: 800, height: 600, active: true },
    ]);
    const win = FakeBrowserWindow.instances[0]!;
    let detachCalls = 0;
    win.webContents.debugger = {
      isAttached: () => true,
      detach: () => {
        detachCalls += 1;
      },
    };

    // Reload advances loadGen, so non-abort rejection from prior loadURL must be ignored.
    mgr.reload("f1");
    rejectInitial(new Error("ERR_CONNECTION_REFUSED"));
    await Promise.resolve();
    await Promise.resolve();
    expect(sent.map((m) => (m.payload as { phase: string }).phase)).toEqual(["loading", "loading"]);

    // Dispose transitions to terminal disposed once (no double detach when win emits closed).
    mgr.disposeAll();
    mgr.disposeAll();
    expect(detachCalls).toBe(1);

    // Late lifecycle events and paint after dispose emit zero status updates and release textures.
    const countBefore = sent.length;
    win.webContents.emit("did-finish-load");
    win.webContents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", "http://localhost:5175/a", true);
    win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    let released = 0;
    win.webContents.emit("paint", {
      texture: {
        textureInfo: {},
        release: () => {
          released += 1;
        },
      },
    });
    expect(sent.length).toBe(countBefore);
    expect(released).toBe(1);
    expect(sharedTextureMock.importSharedTexture).not.toHaveBeenCalled();
  });
});
