import { type ClientRequest, request as httpRequest } from "node:http";
import { parseJsonUnknown } from "../e2e-types.ts";

function parseRawJson(rawText: string, status: number, url: string): unknown {
  if (rawText.trim().length === 0) return null;
  try {
    return parseJsonUnknown(rawText, `HTTP ${status} ${url}`);
  } catch {
    return rawText;
  }
}

function writeChunkedBody(req: ClientRequest, bytes: Buffer, stopCheck: () => boolean): () => void {
  if (bytes.length <= 65_536) {
    req.end(bytes);
    return () => undefined;
  }
  req.flushHeaders();
  let off = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const step = (): void => {
    timer = null;
    if (stopCheck() || req.destroyed || req.socket?.destroyed) return;
    const end = Math.min(off + 65_536, bytes.length);
    const ok = req.write(bytes.subarray(off, end));
    off = end;
    if (off >= bytes.length) {
      req.end();
      return;
    }
    if (!ok) req.once("drain", step);
    else timer = setTimeout(step, 1);
  };
  timer = setTimeout(step, 30);
  return () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

export function postBlobHttp(
  urlStr: string,
  bytes: Buffer,
  mime: string,
): Promise<{ status: number; body: unknown; rawText: string }> {
  const target = new URL(urlStr);
  return new Promise((resolve, reject) => {
    let settled = false;
    let gotResponse = false;
    let cancelWrite: (() => void) | null = null;
    const onErr = (err: NodeJS.ErrnoException): void => {
      cancelWrite?.();
      if (settled || gotResponse) return;
      if (err.code === "EPIPE" || err.code === "ECONNRESET") {
        setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        }, 500);
        return;
      }
      settled = true;
      reject(err);
    };
    const req = httpRequest(
      {
        agent: false,
        hostname: target.hostname,
        port: Number(target.port || 80),
        path: `${target.pathname}${target.search}`,
        method: "POST",
        headers: { "Content-Type": mime, "Content-Length": String(bytes.length) },
      },
      (res) => {
        gotResponse = true;
        cancelWrite?.();
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          if (settled) return;
          settled = true;
          const rawText = Buffer.concat(chunks).toString("utf8");
          const status = res.statusCode ?? 0;
          resolve({ status, body: parseRawJson(rawText, status, urlStr), rawText });
        });
      },
    );
    req.on("socket", (sock) => sock.on("error", onErr));
    req.on("error", onErr);
    cancelWrite = writeChunkedBody(req, bytes, () => gotResponse || settled);
  });
}
