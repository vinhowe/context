import type { NativeImage } from "electron";
import { describe, expect, it } from "vitest";
import {
  encodeBoundedNativeSnapshot,
  isAllowedElectronLiveFrameUrl,
  isWidgetHtmlSpec,
  parseWidgetConsoleMessage,
  toWidgetDataUrl,
  WIDGET_SANDBOX_URL,
} from "./live-frames-helpers";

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

  it("validates isolated HTML widget specs, data URL encoding, and bridge console messages", () => {
    expect(
      isWidgetHtmlSpec({
        frameId: "w1",
        url: WIDGET_SANDBOX_URL,
        width: 320,
        height: 240,
        active: true,
        html: "<p>Hi</p>",
      }),
    ).toBe(true);
    expect(
      isWidgetHtmlSpec({ frameId: "w1", url: "http://localhost:5175", width: 320, height: 240, active: true }),
    ).toBe(false);
    expect(toWidgetDataUrl("<div>ok</div>")).toBe("data:text/html;charset=utf-8,%3Cdiv%3Eok%3C%2Fdiv%3E");
    expect(parseWidgetConsoleMessage('__CANVAS_WIDGET_MSG__{"type":"ready"}')).toEqual({ type: "ready" });
    expect(parseWidgetConsoleMessage("regular log")).toBeNull();
  });
});
