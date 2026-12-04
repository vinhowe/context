import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, type ReadStream } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { createConnection, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHub, type Hub } from "./hub.ts";
import { fromWeb } from "./pagefetch.ts";
import { pipeFileStream } from "./range.ts";
import { AssetStore } from "./store.ts";

const dirs: string[] = [];
const hubs: Hub[] = [];

afterEach(async () => {
  await Promise.all(hubs.splice(0).map((h) => h.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

describe("hub resilience and resource cleanup", () => {
  it("rejects createHub cleanly on EADDRINUSE without leaking timers or crashing", async () => {
    const d1 = makeDir("hub-bind-1-");
    const d2 = makeDir("hub-bind-2-");
    const first = await createHub({ dir: d1, port: 0, host: "127.0.0.1", log: () => undefined });
    hubs.push(first);

    await expect(createHub({ dir: d2, port: first.port, host: "127.0.0.1", log: () => undefined })).rejects.toThrow(
      /EADDRINUSE/i,
    );
  });

  it("survives malformed WebSocket upgrade URLs and closes active SSE streams on hub.close()", async () => {
    const d = makeDir("hub-upgrade-");
    const h = await createHub({ dir: d, port: 0, host: "127.0.0.1", log: () => undefined });
    hubs.push(h);

    // Raw TCP upgrade request with invalid URL syntax must close socket without crashing hub.
    await new Promise<void>((resolve) => {
      const sock = createConnection({ host: "127.0.0.1", port: h.port }, () => {
        sock.write(
          "GET http://[::1 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
        );
      });
      sock.on("close", () => resolve());
      sock.on("error", () => resolve());
    });

    // Hub remains healthy and serves SSE, then cleanly ends SSE on close().
    const res = await fetch(`http://127.0.0.1:${h.port}/issues/stream?after=0`);
    expect(res.status).toBe(200);
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    if (!reader) return;
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);

    hubs.splice(hubs.indexOf(h), 1);
    await h.close();
    const afterClose = await reader.read().catch(() => ({ done: true, value: undefined }));
    expect(afterClose.done).toBe(true);
  });

  it("destroys file ReadStream on response abort and handles read errors without uncaught exceptions", () => {
    let streamDestroyed = false;
    const fakeStream = Object.assign(new EventEmitter(), {
      destroyed: false,
      destroy() {
        streamDestroyed = true;
        this.destroyed = true;
      },
      pipe: () => undefined,
    });
    const fakeRes = Object.assign(new EventEmitter(), {
      headersSent: false,
      writableEnded: false,
      status: 0,
      ended: false,
      writeHead(code: number) {
        this.status = code;
      },
      end() {
        this.ended = true;
        this.writableEnded = true;
      },
      destroy: () => undefined,
    });

    pipeFileStream(fakeStream as unknown as ReadStream, fakeRes as unknown as ServerResponse);
    fakeStream.emit("error", new Error("ENOENT"));
    expect(fakeRes.status).toBe(404);
    expect(fakeRes.ended).toBe(true);

    fakeRes.emit("close");
    expect(streamDestroyed).toBe(true);
  });

  it("caps chunked HTTP responses without Content-Length strictly at max bytes in fromWeb", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      for (let i = 0; i < 64; i++) res.write(Buffer.alloc(4096, 0x61));
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const got = await fromWeb(`http://127.0.0.1:${port}/stream`, 1024);
      expect(got).not.toBeNull();
      expect(got?.body.byteLength).toBe(1024);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("handles concurrent AssetStore.put calls for the same content hash safely", () => {
    const store = new AssetStore(makeDir("hub-asset-put-"));
    const bytes = Buffer.from("same-payload");
    const sha = createHash("sha256").update(bytes).digest("hex");
    expect(store.put(`${sha}.png`, bytes)).toBe(true);
    expect(store.put(`${sha}.png`, bytes)).toBe(true);
    expect(store.has(`${sha}.png`)).toBe(true);
  });
});
