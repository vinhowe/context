import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseCicpColor, parseGainMapXmp, parseIso21496Binary, parseJpegGainMap } from "./gain-map.ts";

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function makeJpegSeg(marker: number, payload: Uint8Array): Uint8Array {
  const segLen = payload.byteLength + 2;
  const out = new Uint8Array(4 + payload.byteLength);
  out[0] = 0xff;
  out[1] = marker;
  out[2] = (segLen >>> 8) & 0xff;
  out[3] = segLen & 0xff;
  out.set(payload, 4);
  return out;
}

function makeJpeg(
  segments: readonly Uint8Array[],
  scanBytes: readonly number[] = [0x12, 0xff, 0x00, 0x34],
): Uint8Array {
  return concatBytes([
    new Uint8Array([0xff, 0xd8]),
    ...segments,
    new Uint8Array([0xff, 0xda, 0x00, 0x02, ...scanBytes, 0xff, 0xd9]),
  ]);
}

function makeXmpSeg(xml: string): Uint8Array {
  return makeJpegSeg(0xe1, new TextEncoder().encode(`http://ns.adobe.com/xap/1.0/\0${xml}`));
}

function makeExifOrientationSeg(orientation: number): Uint8Array {
  // Little-endian TIFF with 1 IFD entry: tag 0x0112 (Orientation), type SHORT (3), count 1, value = orientation.
  const payload = new Uint8Array([
    0x45,
    0x78,
    0x69,
    0x66,
    0x00,
    0x00, // "Exif\0\0"
    0x49,
    0x49,
    0x2a,
    0x00,
    0x08,
    0x00,
    0x00,
    0x00, // II* offset=8
    0x01,
    0x00, // 1 entry
    0x12,
    0x01,
    0x03,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00,
    orientation & 0xff,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
  return makeJpegSeg(0xe1, payload);
}

function makeIso21496Payload(): Uint8Array {
  const buf = new ArrayBuffer(21 + 40);
  const dv = new DataView(buf);
  dv.setUint16(0, 0, false); // min_version
  dv.setUint16(2, 0, false); // writer_version
  dv.setUint8(4, 0x40); // single-channel, use_base_colour_space
  dv.setUint32(5, 0, false);
  dv.setUint32(9, 1, false); // base_headroom = 0
  dv.setUint32(13, 2500, false);
  dv.setUint32(17, 1000, false); // alt_headroom = 2.5
  dv.setInt32(21, -500, false);
  dv.setUint32(25, 1000, false); // min = -0.5
  dv.setInt32(29, 3000, false);
  dv.setUint32(33, 1000, false); // max = 3.0
  dv.setUint32(37, 1200, false);
  dv.setUint32(41, 1000, false); // gamma = 1.2
  dv.setInt32(45, 1, false);
  dv.setUint32(49, 64, false); // base_offset = 1/64
  dv.setInt32(53, 1, false);
  dv.setUint32(57, 64, false); // alt_offset = 1/64
  return new Uint8Array(buf);
}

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

void describe("HDR gain-map JPEG & CICP container parser", () => {
  void it("parses Apple/Adobe HDRToneMap XMP gain map while skipping non-gain-map portrait aux JPEGs", () => {
    const primary = makeJpeg([makeExifOrientationSeg(6)]);
    const depthAux = makeJpeg([
      makeXmpSeg(`<rdf:Description apdi:AuxiliaryImageType="urn:com:apple:photo:2017:aux:disparity"/>`),
    ]);
    const gainAux = makeJpeg([
      makeXmpSeg(`
        <rdf:Description xmlns:HDRToneMap="http://ns.adobe.com/hdr-gain-map/1.0/">
          <HDRToneMap:GainMapMin>0.279610</HDRToneMap:GainMapMin>
          <HDRToneMap:GainMapMax>3.278450</HDRToneMap:GainMapMax>
          <HDRToneMap:Gamma>1.000000</HDRToneMap:Gamma>
          <HDRToneMap:OffsetSDR>0.000010</HDRToneMap:OffsetSDR>
          <HDRToneMap:OffsetHDR>0.000010</HDRToneMap:OffsetHDR>
          <HDRToneMap:BaseHeadroom>0.000000</HDRToneMap:BaseHeadroom>
          <HDRToneMap:AlternateHeadroom>2.300450</HDRToneMap:AlternateHeadroom>
          <HDRToneMap:BaseRenditionIsHDR>0</HDRToneMap:BaseRenditionIsHDR>
        </rdf:Description>
      `),
    ]);

    const parsed = parseJpegGainMap(concatBytes([primary, depthAux, gainAux]));
    assert.ok(parsed);
    assert.equal(parsed.baseBytes.byteLength, primary.byteLength);
    assert.equal(parsed.gainBytes.byteLength, gainAux.byteLength);
    assert.ok(Math.abs(parsed.meta.gainMapMin[0] - 0.27961) < 1e-5);
    assert.ok(Math.abs(parsed.meta.gainMapMax[0] - 3.27845) < 1e-5);
    assert.ok(Math.abs(parsed.meta.alternateHeadroom - 2.30045) < 1e-5);
    assert.equal(parsed.meta.baseRenditionIsHdr, false);
    assert.equal(parsed.meta.gainOrientation, 6);
  });

  void it("parses Android UltraHDR hdrgm attributes, 3-channel rdf:Seq, and legacy Apple HDRGainMap XMP", () => {
    const ultra = parseGainMapXmp(
      `<rdf:Description hdrgm:Version="1.0" hdrgm:GainMapMax="2.8" hdrgm:HDRCapacityMin="0" hdrgm:HDRCapacityMax="2.4" hdrgm:Gamma="1.1"/>`,
    );
    assert.ok(ultra);
    assert.deepEqual(ultra.gainMapMax, [2.8, 2.8, 2.8]);
    assert.equal(ultra.alternateHeadroom, 2.4);
    assert.equal(ultra.gamma[0], 1.1);

    const threeChan = parseGainMapXmp(`
      <rdf:Description>
        <hdrgm:GainMapMax><rdf:Seq><rdf:li>2.1</rdf:li><rdf:li>2.4</rdf:li><rdf:li>2.7</rdf:li></rdf:Seq></hdrgm:GainMapMax>
      </rdf:Description>
    `);
    assert.ok(threeChan);
    assert.deepEqual(threeChan.gainMapMax, [2.1, 2.4, 2.7]);

    const legacy = parseGainMapXmp(
      `<rdf:Description apdi:AuxiliaryImageType="urn:com:apple:photo:2020:aux:hdrgainmap" HDRGainMap:HDRGainMapHeadroom="4.0"/>`,
    );
    assert.ok(legacy);
    assert.ok(Math.abs(legacy.gainMapMax[0] - 2.0) < 1e-6);
  });

  void it("parses ISO 21496-1 binary APP2 metadata and rejects plain SDR JPEGs", () => {
    const payload = makeIso21496Payload();
    const meta = parseIso21496Binary(payload);
    assert.ok(meta);
    assert.deepEqual(meta.gainMapMin, [-0.5, -0.5, -0.5]);
    assert.deepEqual(meta.gainMapMax, [3, 3, 3]);
    assert.deepEqual(meta.gamma, [1.2, 1.2, 1.2]);
    assert.equal(meta.alternateHeadroom, 2.5);

    const isoSeg = makeJpegSeg(0xe2, concatBytes([new TextEncoder().encode("urn:iso:std:iso:ts:21496:-1\0"), payload]));
    const parsed = parseJpegGainMap(concatBytes([makeJpeg([]), makeJpeg([isoSeg])]));
    assert.ok(parsed);
    assert.equal(parsed.meta.alternateHeadroom, 2.5);
    assert.equal(parsed.meta.gainOrientation, 1);

    assert.equal(parseJpegGainMap(makeJpeg([])), null);
  });

  void it("parses PNG cICP and AVIF colr nclx PQ/HLG signaling while ignoring SDR", () => {
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pqPng = concatBytes([
      sig,
      makePngChunk("cICP", new Uint8Array([9, 16, 0, 1])),
      makePngChunk("IDAT", new Uint8Array([0])),
    ]);
    const hlgPng = concatBytes([
      sig,
      makePngChunk("cICP", new Uint8Array([12, 18, 0, 0])),
      makePngChunk("IDAT", new Uint8Array([0])),
    ]);
    const sdrPng = concatBytes([
      sig,
      makePngChunk("cICP", new Uint8Array([1, 13, 0, 1])),
      makePngChunk("IDAT", new Uint8Array([0])),
    ]);

    assert.deepEqual(parseCicpColor(pqPng, "image/png"), { primaries: 9, transfer: 16, fullRange: true });
    assert.deepEqual(parseCicpColor(hlgPng, "image/png"), { primaries: 12, transfer: 18, fullRange: false });
    assert.equal(parseCicpColor(sdrPng, "image/png"), null);

    const avifPq = concatBytes([
      new TextEncoder().encode("\x00\x00\x00\x14ftypavif\x00\x00\x00\x00mif1"),
      new Uint8Array([
        0x00,
        0x00,
        0x00,
        0x13, // size = 19
        0x63,
        0x6f,
        0x6c,
        0x72, // "colr"
        0x6e,
        0x63,
        0x6c,
        0x78, // "nclx"
        0x00,
        0x09, // BT.2020
        0x00,
        0x10, // PQ (16)
        0x00,
        0x09, // matrix
        0x80, // full range
      ]),
    ]);
    assert.deepEqual(parseCicpColor(avifPq, "image/avif"), { primaries: 9, transfer: 16, fullRange: true });
  });
});
