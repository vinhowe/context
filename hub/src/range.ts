// Single-range HTTP byte serving (`206 Partial Content` / `416`) for issue media playback.
import { createReadStream, statSync, type ReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";

export interface ByteRange {
  start: number;
  end: number;
}

const RANGE_RE = /^bytes=(\d*)-(\d*)$/;

function parseSuffixRange(rawEnd: string, size: number): ByteRange | "invalid" {
  const suffix = Number(rawEnd);
  if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
  return { start: Math.max(0, size - suffix), end: size - 1 };
}

function parseBoundedRange(rawStart: string, rawEnd: string, size: number): ByteRange | "invalid" {
  const start = Number(rawStart);
  const end = rawEnd ? Math.min(size - 1, Number(rawEnd)) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "invalid";
  return start >= 0 && start < size && end >= start ? { start, end } : "invalid";
}

/** Parse a single HTTP `Range: bytes=...` header against a file of `size` bytes. */
export function parseByteRange(header: string | undefined, size: number): ByteRange | "invalid" | null {
  if (!header) return null;
  const match = RANGE_RE.exec(header.trim());
  if (!match || size <= 0) return "invalid";
  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (!rawStart && !rawEnd) return "invalid";
  return rawStart ? parseBoundedRange(rawStart, rawEnd, size) : parseSuffixRange(rawEnd, size);
}

export interface ServeFileOptions {
  path: string;
  contentType: string;
  headers?: Record<string, string>;
}

/** Pipe a file ReadStream to an HTTP response, destroying the stream on client abort and catching read errors. */
export function pipeFileStream(stream: ReadStream, res: ServerResponse): void {
  res.on("close", () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "no such asset" }));
    } else if (!res.writableEnded) {
      res.destroy();
    }
  });
  stream.pipe(res);
}

/** Stream a file over HTTP with `Accept-Ranges: bytes` and RFC 9110 `Range` support. */
export function serveFileWithRange(req: IncomingMessage, res: ServerResponse, opts: ServeFileOptions): void {
  const size = statSync(opts.path).size;
  const baseHeaders: Record<string, string | number> = {
    ...opts.headers,
    "content-type": opts.contentType,
    "accept-ranges": "bytes",
  };
  const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : undefined;
  const parsed = parseByteRange(rangeHeader, size);

  if (parsed === "invalid") {
    res.writeHead(416, { ...opts.headers, "content-range": `bytes */${String(size)}` });
    res.end();
    return;
  }

  if (parsed) {
    const length = parsed.end - parsed.start + 1;
    res.writeHead(206, {
      ...baseHeaders,
      "content-range": `bytes ${String(parsed.start)}-${String(parsed.end)}/${String(size)}`,
      "content-length": length,
    });
    if (req.method === "HEAD") return void res.end();
    pipeFileStream(createReadStream(opts.path, { start: parsed.start, end: parsed.end }), res);
    return;
  }

  res.writeHead(200, { ...baseHeaders, "content-length": size });
  if (req.method === "HEAD") return void res.end();
  pipeFileStream(createReadStream(opts.path), res);
}
