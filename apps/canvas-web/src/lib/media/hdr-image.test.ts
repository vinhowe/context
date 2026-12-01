import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BlobCache, computeSha256Hex, validateMediaMagic } from "./blob-cache.ts";
import { inspectImageColorCapabilities, isWideOrHdrImage } from "./hdr-image.ts";

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const len = data.byteLength;
  out[0] = (len >>> 24) & 0xff;
  out[1] = (len >>> 16) & 0xff;
  out[2] = (len >>> 8) & 0xff;
  out[3] = len & 0xff;
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  return out;
}

function makePng(bitDepth: number, extraChunks: Uint8Array[] = []): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = new Uint8Array(13);
  ihdrData[3] = 1; // width = 1
  ihdrData[7] = 1; // height = 1
  ihdrData[8] = bitDepth;
  const chunks = [sig, makePngChunk("IHDR", ihdrData), ...extraChunks, makePngChunk("IDAT", new Uint8Array([0]))];
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return merged;
}

function makeJpegWithApp(markerByte: number, payloadText: string): Uint8Array {
  const payload = new TextEncoder().encode(payloadText);
  const segLen = payload.byteLength + 2;
  const out = new Uint8Array(2 + 4 + payload.byteLength + 2);
  out[0] = 0xff;
  out[1] = 0xd8;
  out[2] = 0xff;
  out[3] = markerByte;
  out[4] = (segLen >>> 8) & 0xff;
  out[5] = segLen & 0xff;
  out.set(payload, 6);
  out[out.byteLength - 2] = 0xff;
  out[out.byteLength - 1] = 0xd9;
  return out;
}

void describe("AVIF magic & HDR/wide-gamut image container inspection (ctx-47137d)", () => {
  void it("detects AVIF major-brand and compatible-brand ISO BMFF headers while rejecting MP4", () => {
    const avifMajor = new Uint8Array([
      0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00,
    ]);
    const avifCompat = new Uint8Array([
      0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x69, 0x66, 0x31, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x69, 0x61,
      0x66, 0x61, 0x76, 0x69, 0x66,
    ]);
    const mp4 = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34,
      0x32, 0x69, 0x73, 0x6f, 0x6d,
    ]);

    assert.equal(validateMediaMagic(avifMajor), "image/avif");
    assert.equal(validateMediaMagic(avifCompat), "image/avif");
    assert.equal(validateMediaMagic(mp4), null);
    assert.deepEqual(inspectImageColorCapabilities(avifMajor, "image/avif"), {
      isHdrOrWideGamut: true,
      reason: "avif",
    });
  });

  void it("detects HDR PNG (cICP, 16-bit IHDR, iCCP) while keeping plain 8-bit PNG as SDR", () => {
    const sdrPng = makePng(8);
    assert.deepEqual(inspectImageColorCapabilities(sdrPng, "image/png"), { isHdrOrWideGamut: false, reason: "sdr" });

    const png16 = makePng(16);
    assert.deepEqual(inspectImageColorCapabilities(png16, "image/png"), {
      isHdrOrWideGamut: true,
      reason: "png-16bit",
    });

    const pngCicp = makePng(8, [makePngChunk("cICP", new Uint8Array([9, 16, 0, 1]))]);
    assert.deepEqual(inspectImageColorCapabilities(pngCicp, "image/png"), {
      isHdrOrWideGamut: true,
      reason: "png-cicp",
    });

    const pngIccp = makePng(8, [makePngChunk("iCCP", new Uint8Array([0x50, 0x33, 0x00]))]);
    assert.deepEqual(inspectImageColorCapabilities(pngIccp, "image/png"), {
      isHdrOrWideGamut: true,
      reason: "png-iccp",
    });
  });

  void it("detects UltraHDR / ISO 21496-1 / MPF JPEG gain maps and Display P3 ICC profiles", () => {
    const sdrJpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9,
    ]);
    assert.equal(isWideOrHdrImage(sdrJpeg, "image/jpeg"), false);

    const ultraHdr = makeJpegWithApp(0xe1, "http://ns.adobe.com/xap/1.0/\0<rdf:Description hdrgm:Version='1.0'/>");
    assert.deepEqual(inspectImageColorCapabilities(ultraHdr, "image/jpeg"), {
      isHdrOrWideGamut: true,
      reason: "jpeg-gainmap",
    });

    const isoGainMap = makeJpegWithApp(0xe2, "urn:iso:std:iso:ts:21496:-1\0payload");
    assert.deepEqual(inspectImageColorCapabilities(isoGainMap, "image/jpeg"), {
      isHdrOrWideGamut: true,
      reason: "jpeg-gainmap",
    });

    const mpfGainMap = makeJpegWithApp(0xe2, "MPF\0II*\0");
    assert.deepEqual(inspectImageColorCapabilities(mpfGainMap, "image/jpeg"), {
      isHdrOrWideGamut: true,
      reason: "jpeg-gainmap",
    });

    const p3Icc = makeJpegWithApp(0xe2, "ICC_PROFILE\0\x01\x01Display P3");
    assert.deepEqual(inspectImageColorCapabilities(p3Icc, "image/jpeg"), {
      isHdrOrWideGamut: true,
      reason: "jpeg-icc",
    });
  });

  void it("detects WebP ICCP flag in VP8X extended header", () => {
    const webpIcc = new Uint8Array(24);
    webpIcc.set(new TextEncoder().encode("RIFF\x10\x00\x00\x00WEBPVP8X"));
    webpIcc[20] = 0x20;
    assert.deepEqual(inspectImageColorCapabilities(webpIcc, "image/webp"), {
      isHdrOrWideGamut: true,
      reason: "webp-iccp",
    });

    const webpSdr = new Uint8Array(24);
    webpSdr.set(new TextEncoder().encode("RIFF\x10\x00\x00\x00WEBPVP8X"));
    webpSdr[20] = 0x10; // alpha only, no ICC
    assert.equal(isWideOrHdrImage(webpSdr, "image/webp"), false);
  });

  void it("propagates isHdrOrWide metadata through BlobCache.getImageSource", async () => {
    const pngCicp = makePng(8, [makePngChunk("cICP", new Uint8Array([9, 16, 0, 1]))]);
    const sha = await computeSha256Hex(pngCicp);
    let closed = 0;
    const cache = new BlobCache({
      indexedDBImpl: null,
      createImageBitmapImpl: () =>
        Promise.resolve({
          width: 100,
          height: 50,
          close: () => {
            closed++;
          },
        }),
    });
    await cache.putLocal(sha, "image/png", pngCicp);
    const res = await cache.getImageSource(sha, undefined, { preferHdrElement: true });
    assert.equal(res.status, "loaded");
    assert.equal(res.isHdrOrWide, true);
    assert.equal(res.source.width, 100);
    res.source.release();
    assert.equal(closed, 1);
    cache.dispose();
  });
});
