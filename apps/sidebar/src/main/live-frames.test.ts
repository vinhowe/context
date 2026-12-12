import type { BrowserWindow, NativeImage, WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeBrowserWindow, FakeWebContents } from "$tests/test-electron-fakes";
import type { SliceableFrameState } from "./live-frames.js";

const sharedTextureMock = {
  importSharedTexture: vi.fn(),
  sendSharedTexture: vi.fn(),
};

vi.mock("electron", () => ({
  BrowserWindow: FakeBrowserWindow,
  sharedTexture: sharedTextureMock,
}));

const {
  LiveFrameManager,
  applyOffscreenFrameSlice,
  encodeBoundedNativeSnapshot,
  isAllowedElectronLiveFrameUrl,
  resolveFrameSlice,
} = await import("./live-frames.js");

function makeOwner() {
  const owner = new FakeWebContents();
  return { owner, sent: owner.sent };
}

function makeFakeImage(opts: { pngSize: number; jpegScale: number; width: number; height: number }): NativeImage {
  const build = (w: number, h: number): NativeImage => {
    const ratio = (w * h) / (opts.width * opts.height);
    return {
      isEmpty: () => w <= 0 || h <= 0,
      getSize: () => ({ width: w, height: h }),
      toPNG: () => Buffer.alloc(Math.max(16, Math.round(opts.pngSize * ratio)), 0x41),
      toJPEG: (quality: number) =>
        Buffer.alloc(Math.max(16, Math.round(opts.jpegScale * ratio * (quality / 100))), 0x42),
      resize: (size: { width?: number; height?: number }) => build(size.width ?? w, size.height ?? h),
    } as unknown as NativeImage;
  };
  return build(opts.width, opts.height);
}

describe("Electron LiveFrameManager helpers", () => {
  it("enforces strict loopback http and https URL allowlist", () => {
    expect(isAllowedElectronLiveFrameUrl("http://localhost:5175")).toBe(true);
    expect(isAllowedElectronLiveFrameUrl("http://127.0.0.1:4511/test")).toBe(true);
    expect(isAllowedElectronLiveFrameUrl("https://share-dev.example.test")).toBe(true);
    expect(isAllowedElectronLiveFrameUrl("http://evil.example")).toBe(false);
    expect(isAllowedElectronLiveFrameUrl("file:///Users/user/.ssh/id_ed25519")).toBe(false);
    expect(isAllowedElectronLiveFrameUrl("chrome://settings")).toBe(false);
  });

  it("bounds native snapshots to <= 512 KB via PNG -> JPEG -> downscaled JPEG", () => {
    const small = encodeBoundedNativeSnapshot(
      makeFakeImage({ pngSize: 40_000, jpegScale: 20_000, width: 390, height: 700 }),
    );
    expect(small?.startsWith("data:image/png;base64,")).toBe(true);
    expect(Buffer.byteLength(small ?? "", "utf8")).toBeLessThanOrEqual(512 * 1024);

    const huge = encodeBoundedNativeSnapshot(
      makeFakeImage({ pngSize: 1_200_000, jpegScale: 900_000, width: 1800, height: 1200 }),
    );
    expect(huge?.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(Buffer.byteLength(huge ?? "", "utf8")).toBeLessThanOrEqual(512 * 1024);
  });

  it("applies clipped Retina slices via CDP Emulation.setDeviceMetricsOverride with scroll offset", async () => {
    const resolved = resolveFrameSlice({
      frameId: "f1",
      url: "http://localhost:5175",
      width: 1280,
      height: 800,
      active: true,
      slice: {
        cropX: 500,
        cropY: 300,
        cropW: 200,
        cropH: 150,
        rasterScale: 8,
        dpr: 2,
        uvRect: { u0: 500 / 1280, v0: 300 / 800, u1: 700 / 1280, v1: 450 / 800 },
      },
    });
    expect(resolved.texW).toBe(3200);
    expect(resolved.texH).toBe(2400);
    expect(resolved.isFull).toBe(false);
    expect(resolved.needsEmulation).toBe(true);

    const commands: { method: string; params: Record<string, unknown> }[] = [];
    let resized: [number, number] | null = null;
    let attached = false;
    let invalidated = 0;
    const fakeWin = {
      isDestroyed: () => false,
      setContentSize: (w: number, h: number) => {
        resized = [w, h];
      },
      webContents: {
        debugger: {
          isAttached: () => attached,
          attach: () => {
            attached = true;
          },
          sendCommand: (method: string, params: Record<string, unknown> = {}) => {
            commands.push({ method, params });
            return Promise.resolve({});
          },
        },
        executeJavaScript: () => Promise.resolve([0, 400]),
        setZoomFactor: () => undefined,
        invalidate: () => {
          invalidated += 1;
        },
      },
    } as unknown as BrowserWindow;

    const state: SliceableFrameState = {
      win: fakeWin,
      slice: resolveFrameSlice({ frameId: "f1", url: "http://localhost:5175", width: 1280, height: 800, active: true }),
      committedUvRect: { u0: 0, v0: 0, u1: 1, v1: 1 },
      usingEmulation: false,
      applyingSlice: false,
      sliceGen: 0,
      scrollTimer: null,
    };

    await applyOffscreenFrameSlice(state, resolved);
    expect(resized).toEqual([3200, 2400]);
    expect(attached).toBe(true);
    expect(state.usingEmulation).toBe(true);
    expect(state.applyingSlice).toBe(false);
    expect(state.committedUvRect).toEqual(resolved.uvRect);
    expect(invalidated).toBe(1);
    expect(commands.at(0)).toEqual({
      method: "Emulation.setDeviceMetricsOverride",
      params: {
        width: 1280,
        height: 800,
        deviceScaleFactor: 2,
        mobile: false,
        dontSetVisibleSize: true,
        viewport: { x: 500, y: 700, width: 200, height: 150, scale: 8 },
      },
    });
  });
});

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
