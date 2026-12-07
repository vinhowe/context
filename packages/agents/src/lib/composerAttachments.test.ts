import { PROVIDER_SEND_TURN_MAX_FILE_BYTES, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  composerSendReadiness,
  formatBytes,
  normalizeAttachmentFile,
  validateAttachmentBatch,
} from "./composerAttachments";

function fileWithSize(name: string, type: string, sizeBytes: number): File {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: sizeBytes });
  return file;
}

describe("composerAttachments", () => {
  it("classifies supported images as image and unnamed clipboard images with a generated filename", () => {
    const pasted = normalizeAttachmentFile(fileWithSize("", "image/png", 1200), 0);
    expect(pasted.kind).toBe("image");
    expect(pasted.name).toBe("pasted-image-1.png");
    expect(pasted.mimeType).toBe("image/png");

    const fromExt = normalizeAttachmentFile(fileWithSize("photo.webp", "", 2048), 1);
    expect(fromExt.kind).toBe("image");
    expect(fromExt.mimeType).toBe("image/webp");
  });

  it("treats non-image and unsupported image MIME types (like SVG) as file attachments", () => {
    const svg = normalizeAttachmentFile(fileWithSize("diagram.svg", "image/svg+xml", 500));
    expect(svg.kind).toBe("file");
    expect(svg.mimeType).toBe("image/svg+xml");

    const bin = normalizeAttachmentFile(fileWithSize("", "", 100), 2);
    expect(bin.kind).toBe("file");
    expect(bin.name).toBe("attachment-3");
    expect(bin.mimeType).toBe("application/octet-stream");
  });

  it("rejects empty files, oversized images/files, and total image budget overflows", () => {
    const empty = normalizeAttachmentFile(fileWithSize("empty.png", "image/png", 0));
    const okImg = normalizeAttachmentFile(fileWithSize("ok.png", "image/png", 4096));
    const bigImg = normalizeAttachmentFile(
      fileWithSize("huge.png", "image/png", PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1),
    );
    const bigPdf = normalizeAttachmentFile(
      fileWithSize("huge.pdf", "application/pdf", PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1),
    );

    const res = validateAttachmentBatch([], [empty, okImg, bigImg, bigPdf]);
    expect(res.accepted).toEqual([okImg]);
    expect(res.errors).toHaveLength(3);
  });

  it("enforces combined image total limit across existing and incoming items", () => {
    const existing = Array.from({ length: 8 }, () => ({
      kind: "image" as const,
      mimeType: "image/png",
      sizeBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
    }));
    const extra = normalizeAttachmentFile(fileWithSize("extra.png", "image/png", 1024));
    const res = validateAttachmentBatch(existing, [extra]);
    expect(res.accepted).toEqual([]);
    expect(res.errors[0]).toContain("80 MiB");
  });

  it("computes send readiness for text-only, attachment-only, uploading, and failed states", () => {
    expect(composerSendReadiness("", [])).toEqual({
      hasContent: false,
      uploading: false,
      hasFailed: false,
      canSend: false,
    });
    expect(composerSendReadiness("", [{ status: "ready" }]).canSend).toBe(true);
    expect(composerSendReadiness("hi", [{ status: "uploading" }])).toEqual({
      hasContent: true,
      uploading: true,
      hasFailed: false,
      canSend: false,
    });
    expect(composerSendReadiness("hi", [{ status: "failed" }])).toEqual({
      hasContent: true,
      uploading: false,
      hasFailed: true,
      canSend: false,
    });
  });

  it("formats byte sizes cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("1 KB");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(10 * 1024 * 1024)).toBe("10.0 MB");
  });
});
