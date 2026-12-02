import type { BrowserWindow, NativeImage } from "electron";
import { describe, expect, it } from "vitest";
import { encodeBoundedNativeSnapshot, isAllowedElectronLiveFrameUrl } from "./live-frames-helpers";
import { applyOffscreenFrameSlice, resolveFrameSlice, type SliceableFrameState } from "./live-frames-slice";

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
