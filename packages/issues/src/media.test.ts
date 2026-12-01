import { describe, expect, it } from "vitest";
import { assetMimeType, isVideoAssetExt } from "./core.ts";

describe("issue asset media helpers", () => {
  it("classifies video attachment extensions case-insensitively", () => {
    for (const ext of ["webm", "mp4", "MP4", "mov", "m4v", "ogv"]) {
      expect(isVideoAssetExt(ext)).toBe(true);
    }
    for (const ext of ["png", "jpg", "jpeg", "webp", "svg", "gif", "txt"]) {
      expect(isVideoAssetExt(ext)).toBe(false);
    }
  });

  it("maps image and video extensions to standard MIME types", () => {
    expect(assetMimeType("png")).toBe("image/png");
    expect(assetMimeType("jpg")).toBe("image/jpeg");
    expect(assetMimeType("avif")).toBe("image/avif");
    expect(assetMimeType("HEIC")).toBe("image/heic");
    expect(assetMimeType("jxl")).toBe("image/jxl");
    expect(assetMimeType("webm")).toBe("video/webm");
    expect(assetMimeType("MP4")).toBe("video/mp4");
    expect(assetMimeType("mov")).toBe("video/quicktime");
    expect(assetMimeType("unknown")).toBe("application/octet-stream");
  });
});
