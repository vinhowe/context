import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import { asNumber, asRecord, asString, assertOk, type CdpSession } from "../e2e-types.ts";
import { postBlobHttp } from "./blob-http.ts";

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(kind: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(kind, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

export function makeSolidPng(width: number, height: number, rgba: readonly [number, number, number, number]): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 4);
    for (let x = 0; x < width; x++) {
      const off = 1 + x * 4;
      row[off] = rgba[0];
      row[off + 1] = rgba[1];
      row[off + 2] = rgba[2];
      row[off + 3] = rgba[3];
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(Buffer.concat(rows))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const VALID_JPEG_B64 =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDVooor8kP1s//Z";

const VALID_WEBP_B64 = "UklGRh4AAABXRUJQVlA4TBEAAAAvB8ABAAdQvHIXpf+BiOh/AAA=";

export function makeValidJpeg(): Buffer {
  return Buffer.from(VALID_JPEG_B64, "base64");
}

export function makeValidWebp(): Buffer {
  return Buffer.from(VALID_WEBP_B64, "base64");
}

export function makeValidPdf(pageCount: number, labelPrefix = "Slice5"): Buffer {
  const objs: string[] = [];
  objs.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  const kids = Array.from({ length: pageCount }, (_, i) => `${4 + i * 2} 0 R`).join(" ");
  objs.push(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>\nendobj\n`);
  objs.push("3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");
  for (let i = 0; i < pageCount; i++) {
    const pageId = 4 + i * 2;
    const contentId = pageId + 1;
    const stream = `BT /F1 24 Tf 72 700 Td (${labelPrefix} Page ${i + 1}) Tj ET\n0 0 0 RG 2 w 72 660 m 400 660 l S\n`;
    objs.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    objs.push(
      `${contentId} 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream\nendobj\n`,
    );
  }
  const chunks: string[] = ["%PDF-1.4\n"];
  const offsets: number[] = [0];
  let pos = Buffer.byteLength(chunks[0] ?? "", "latin1");
  for (const obj of objs) {
    offsets.push(pos);
    chunks.push(obj);
    pos += Buffer.byteLength(obj, "latin1");
  }
  const xrefLines = [`xref\n0 ${offsets.length}\n0000000000 65535 f \n`];
  for (let i = 1; i < offsets.length; i++) {
    xrefLines.push(`${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`);
  }
  chunks.push(xrefLines.join(""));
  chunks.push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`);
  return Buffer.from(chunks.join(""), "latin1");
}

export function makeOversizedPngBuffer(): Buffer {
  const buf = Buffer.alloc(25 * 1024 * 1024 + 4096, 0x41);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buf, 0);
  return buf;
}

export function makeCorruptPayload(kind: "png" | "pdf" | "text"): Buffer {
  if (kind === "png") return Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0xff, 0x00, 0x01]);
  if (kind === "pdf") return Buffer.from("%PDF-1.4\n%%CORRUPT_TRUNCATED\n", "latin1");
  return Buffer.from("not-an-image-or-pdf-payload", "utf8");
}

export function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

export async function uploadBlobApi(
  ownerUrl: string,
  bytes: Buffer,
  mime: string,
): Promise<{ status: number; sha256?: string; mime?: string; byteLen?: number; rawText: string }> {
  const res = await postBlobHttp(`${ownerUrl}/api/blobs`, bytes, mime);
  if (res.status !== 200 && res.status !== 201) {
    return { status: res.status, rawText: res.rawText };
  }
  const rec = asRecord(res.body, "UploadBlobResponse");
  return {
    status: res.status,
    sha256: asString(rec.sha256, "blob.sha256"),
    mime: asString(rec.mime, "blob.mime"),
    byteLen: asNumber(rec.byte_len, "blob.byte_len"),
    rawText: res.rawText,
  };
}

export async function uploadBlobOk(
  ownerUrl: string,
  bytes: Buffer,
  mime: string,
): Promise<{ sha256: string; mime: string; byteLen: number }> {
  const up = await uploadBlobApi(ownerUrl, bytes, mime);
  if ((up.status !== 200 && up.status !== 201) || !up.sha256 || !up.mime || up.byteLen === undefined) {
    throw new Error(`Upload ${mime} failed (${up.status}): ${up.rawText}`);
  }
  return { sha256: up.sha256, mime: up.mime, byteLen: up.byteLen };
}

export async function fetchBlobApi(
  baseUrl: string,
  hash: string,
  opts: { boardId?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: Headers; bytes: Buffer }> {
  const qs = opts.boardId ? `?board=${encodeURIComponent(opts.boardId)}` : "";
  const res = await fetch(`${baseUrl}/api/blobs/${encodeURIComponent(hash)}${qs}`, {
    headers: opts.headers,
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, bytes };
}

export async function dispatchCanvasDropFile(
  cdp: CdpSession,
  opts: { bytes: Buffer; name: string; mime: string; x: number; y: number },
): Promise<void> {
  const b64 = opts.bytes.toString("base64");
  const ok = await cdp.evalJson<boolean>(
    `(() => {
      const c = document.querySelector("canvas");
      if (!c) return false;
      const raw = atob(${JSON.stringify(b64)});
      const arr = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
      const file = new File([arr], ${JSON.stringify(opts.name)}, { type: ${JSON.stringify(opts.mime)} });
      const dt = new DataTransfer();
      dt.items.add(file);
      c.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, clientX: ${opts.x}, clientY: ${opts.y}, dataTransfer: dt }));
      c.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: ${opts.x}, clientY: ${opts.y}, dataTransfer: dt }));
      return true;
    })()`,
  );
  assertOk(ok, "Canvas element missing for synthetic drop");
  await delay(250);
}

export async function dispatchCanvasPasteFile(
  cdp: CdpSession,
  opts: { bytes: Buffer; name: string; mime: string },
): Promise<void> {
  const b64 = opts.bytes.toString("base64");
  const ok = await cdp.evalJson<boolean>(
    `(() => {
      const target = document.querySelector("canvas") ?? document.body;
      const raw = atob(${JSON.stringify(b64)});
      const arr = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
      const file = new File([arr], ${JSON.stringify(opts.name)}, { type: ${JSON.stringify(opts.mime)} });
      const dt = new DataTransfer();
      dt.items.add(file);
      const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt });
      target.dispatchEvent(ev);
      return true;
    })()`,
  );
  assertOk(ok, "Paste dispatch failed");
  await delay(250);
}

export function makeMediaNode(
  id: string,
  opts: {
    x: number;
    y: number;
    width?: number;
    height?: number;
    sha256: string;
    kind: "image" | "pdf_page";
    mime?: string;
    pageIndex?: number;
    isLocked?: boolean;
    zOrder?: string;
  },
): Record<string, unknown> {
  const source =
    opts.kind === "image"
      ? { kind: "image", blob: opts.sha256, mime: opts.mime ?? "image/png" }
      : { kind: "pdf_page", blob: opts.sha256, page_index: opts.pageIndex ?? 0 };
  return {
    id,
    parent: null,
    bounds: { x: opts.x, y: opts.y, width: opts.width ?? 240, height: opts.height ?? 180 },
    rotation_rad: 0,
    z_order: opts.zOrder ?? `z-${id}`,
    kind: {
      type: "media",
      source,
      is_locked: opts.isLocked ?? false,
    },
  };
}
