import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeCropGeometry,
  describeCaptureError,
  formatByteSize,
  formatVideoDuration,
  pickRecorderFormat,
} from "./video-recorder.ts";

void describe("video-recorder helpers", () => {
  void it("maps CSS viewport rects into clamped, even-dimension crop geometry", () => {
    const geom = computeCropGeometry(
      { x: 100, y: 50, width: 301, height: 201 },
      { width: 1000, height: 800 },
      { width: 2000, height: 1600 },
    );
    assert.deepEqual(geom, { sx: 200, sy: 100, sw: 602, sh: 402, outW: 602, outH: 402 });
  });

  void it("downscales large crops to maxEdge while preserving even encoder dimensions", () => {
    const geom = computeCropGeometry(
      { x: 0, y: 0, width: 1920, height: 1080 },
      { width: 1920, height: 1080 },
      { width: 3840, height: 2160 },
      1280,
    );
    assert.equal(geom.outW, 1280);
    assert.equal(geom.outH, 720);
    assert.equal(geom.outW % 2, 0);
    assert.equal(geom.outH % 2, 0);
  });

  void it("clamps out-of-bounds rects inside source dimensions", () => {
    const geom = computeCropGeometry(
      { x: 950, y: 780, width: 400, height: 200 },
      { width: 1000, height: 800 },
      { width: 1000, height: 800 },
    );
    assert.equal(geom.sx + geom.sw <= 1000, true);
    assert.equal(geom.sy + geom.sh <= 800, true);
    assert.equal(geom.outW >= 2 && geom.outW % 2 === 0, true);
    assert.equal(geom.outH >= 2 && geom.outH % 2 === 0, true);
  });

  void it("picks recorder formats in preference order and falls back to mp4 or null", () => {
    assert.deepEqual(
      pickRecorderFormat((m) => m === "video/webm;codecs=vp8" || m === "video/mp4"),
      { mimeType: "video/webm;codecs=vp8", ext: "webm" },
    );
    assert.deepEqual(
      pickRecorderFormat((m) => m === "video/mp4"),
      { mimeType: "video/mp4", ext: "mp4" },
    );
    assert.equal(
      pickRecorderFormat(() => false),
      null,
    );
  });

  void it("formats durations and byte sizes cleanly", () => {
    assert.equal(formatVideoDuration(0), "0:00");
    assert.equal(formatVideoDuration(3900), "0:03");
    assert.equal(formatVideoDuration(25_000), "0:25");
    assert.equal(formatVideoDuration(65_000), "1:05");
    assert.equal(formatVideoDuration(-500), "0:00");

    assert.equal(formatByteSize(512), "512 B");
    assert.equal(formatByteSize(15_360), "15 KB");
    assert.equal(formatByteSize(2.5 * 1024 * 1024), "2.5 MB");
  });

  void it("describes DOMException permission and device errors plainly", () => {
    assert.match(describeCaptureError(new DOMException("denied", "NotAllowedError")), /cancelled/i);
    assert.match(describeCaptureError(new DOMException("missing", "NotFoundError")), /no capturable/i);
    assert.equal(describeCaptureError(new Error("Custom failure")), "Custom failure");
  });
});
