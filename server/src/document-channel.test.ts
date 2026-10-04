import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { DocumentChannel } from "./document-channel.js";
import { DocumentStore } from "./documents.js";
import type { DocumentResponse } from "@note-agent/shared";
import { watchVault } from "./vault-watcher.js";
import { frameText, isRecord } from "./narrow.js";

let vault: string;
let wss: WebSocketServer;
let watcher: ReturnType<typeof watchVault>;
let sockets: WebSocket[];
let watchersFailed: Error[];
beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), "document-wire-"));
  sockets = [];
  watchersFailed = [];
  const store = new DocumentStore({
    vaultDir: vault,
    timeZone: "UTC",
    bindings: [
      {
        id: "generic",
        storage: { format: "json-fence", note: "generic.md" },
        schema: "generic/v1",
        jsonSchema: { type: "object" },
        initialData: { value: 0 },
      },
    ],
  });
  const channel = new DocumentChannel(store);
  watcher = watchVault(
    vault,
    (p) => void channel.noteChanged(p),
    (e) => watchersFailed.push(e),
  );
  wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => wss.once("listening", resolve));
  wss.on("connection", (ws) => {
    channel.connect(ws, (m) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
    });
    let queue = Promise.resolve();
    ws.on("message", (raw) => {
      queue = queue.then(() => channel.handle(ws, JSON.parse(frameText(raw))));
    });
    ws.on("close", () => channel.disconnect(ws));
  });
});
afterEach(async () => {
  watcher.close();
  for (const ws of sockets) ws.terminate();
  for (const ws of wss.clients) ws.terminate();
  await new Promise<void>((resolve) => wss.close(() => resolve()));
  await rm(vault, { recursive: true, force: true });
});
async function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}`);
  sockets.push(ws);
  const inbox: DocumentResponse[] = [];
  ws.on("message", (raw) => inbox.push(JSON.parse(frameText(raw)) as DocumentResponse));
  await new Promise<void>((resolve) => ws.once("open", resolve));
  async function receive(predicate: (m: DocumentResponse) => boolean): Promise<DocumentResponse> {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const match = inbox.find(predicate);
      if (match) {
        inbox.splice(inbox.indexOf(match), 1);
        return match;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`No matching reply: ${JSON.stringify(inbox)}`);
  }
  return { ws, inbox, receive, send: (m: unknown) => ws.send(JSON.stringify(m)) };
}

it("serves and subscribes over WebSocket without hello, including hand edits and deletion", async () => {
  const a = await client();
  const b = await client();
  a.send({ type: "document.subscribe", id: "sub", document: "generic" });
  expect(await a.receive((m) => m.type === "document.state")).toMatchObject({ state: { exists: false } });
  b.send({
    type: "document.commit",
    id: "commit",
    document: "generic",
    operationId: "one",
    baseRevision: null,
    changes: [{ op: "replace", path: "/value", value: 1 }],
  });
  expect(await b.receive((m) => m.type === "document.committed")).toMatchObject({ state: { data: { value: 1 } } });
  expect(await a.receive((m) => m.type === "document.changed")).toMatchObject({ state: { data: { value: 1 } } });
  const path = join(vault, "generic.md");
  const original = await readFile(path, "utf8");
  await writeFile(path, original.replace('"value": 1', '"value": 2'));
  await a.receive((m) => m.type === "document.changed" && isRecord(m.state.data) && m.state.data.value === 2);
  await writeFile(path, "broken json");
  expect(await a.receive((m) => m.type === "document.error")).toMatchObject({ code: "invalid_document" });
  await rm(path);
  expect(await a.receive((m) => m.type === "document.changed" && !m.state.exists)).toMatchObject({
    state: { revision: null },
  });
  expect(watchersFailed).toEqual([]);
});

it("isolates subscriptions and returns correlated conflicts and malformed-request errors", async () => {
  const a = await client();
  const b = await client();
  a.send({ type: "document.subscribe", id: "sub", document: "generic" });
  await a.receive((m) => m.type === "document.state");
  a.send({ type: "document.unsubscribe", id: "unsub", document: "generic" });
  await a.receive((m) => m.type === "document.unsubscribed");
  b.send({
    type: "document.commit",
    id: "commit",
    document: "generic",
    operationId: "one",
    baseRevision: null,
    changes: [{ op: "replace", path: "/value", value: 1 }],
  });
  await b.receive((m) => m.type === "document.committed");
  a.send({ type: "document.get", id: "barrier", document: "generic" });
  await a.receive((m) => m.type === "document.state");
  expect(a.inbox.some((m) => m.type === "document.changed")).toBe(false);
  b.send({
    type: "document.commit",
    id: "stale",
    document: "generic",
    operationId: "two",
    baseRevision: null,
    changes: [],
  });
  expect(await b.receive((m) => m.type === "document.error")).toMatchObject({
    id: "stale",
    code: "conflict",
    state: { data: { value: 1 } },
  });
  b.send({ type: "document.get", id: "unknown", document: "unregistered" });
  expect(await b.receive((m) => m.type === "document.error")).toMatchObject({
    id: "unknown",
    code: "unknown_document",
  });
  b.send({ type: "document.get", id: 42, document: "generic" });
  expect(await b.receive((m) => m.type === "document.error")).toMatchObject({ code: "invalid_request" });
});
