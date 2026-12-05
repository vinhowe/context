// SyncLog clients syncing through a real hub (hub/src/hub.ts): what one device commits the other
// sees in one order; a device that was behind rebases onto what came between; a fact from a device
// pushing without `after` (the phone) and unknown event types come in cleanly; a reset hub stops
// syncing without discarding the local log.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHub, type Hub } from "../../../../hub/src/hub";
import type { Ev } from "./events";
import { memoryStorage, SyncLog } from "./synclog";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

async function startHub(port = 0): Promise<Hub> {
  const dir = mkdtempSync(join(tmpdir(), "hub-"));
  const h = await createHub({ dir, port, host: "127.0.0.1", log: () => undefined });
  cleanup.push(async () => {
    await h.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return h;
}

async function openClient(port: number, name: string): Promise<SyncLog> {
  const log = new SyncLog({
    device: name,
    hub: `ws://127.0.0.1:${port}/sync`,
    storage: memoryStorage(),
    waitForSync: true,
  });
  await log.open();
  cleanup.push(() => {
    log.close();
    return Promise.resolve();
  });
  return log;
}

const BASE_AT_MS = Date.parse("2026-10-14T12:00:00.000Z");
let n = 0;
const createEv = (device: string, text: string): Ev => ({
  id: `F${String(++n)}`,
  type: "create",
  at: new Date(BASE_AT_MS + n * 1000).toISOString(),
  actor: "you",
  device,
  data: { entry: text, text },
});

const texts = (s: SyncLog): string[] => [...s.model.entries.values()].map((e) => e.text);

async function until(pred: () => boolean): Promise<void> {
  await vi.waitFor(
    () => {
      expect(pred()).toBe(true);
    },
    { timeout: 6_000, interval: 20 },
  );
}

describe("SyncLog over the hub", () => {
  it("carries one device's facts to another, in the hub's order", async () => {
    const h = await startHub();
    const a = await openClient(h.port, "mac");
    const b = await openClient(h.port, "panel");
    a.append([createEv("mac", "one"), createEv("mac", "two")]);
    await until(() => texts(b).length === 2);
    b.append([createEv("panel", "three")]);
    await until(() => texts(a).length === 3);
    expect(texts(a)).toEqual(["one", "two", "three"]);
    expect(texts(b)).toEqual(["one", "two", "three"]);
    expect(a.status).toEqual({ state: "online", pending: 0 });
  }, 15_000);

  it("rebases a device's own facts onto what came between, so both end the same", async () => {
    const h = await startHub();
    const a = await openClient(h.port, "mac");
    const b = await openClient(h.port, "panel");
    a.append([createEv("mac", "a1")]);
    b.append([createEv("panel", "b1")]);
    a.append([createEv("mac", "a2")]);
    await until(
      () => texts(a).length === 3 && texts(b).length === 3 && a.status.pending === 0 && b.status.pending === 0,
    );
    expect(texts(a)).toEqual(texts(b));
  }, 15_000);

  it("takes in a fact pushed without after (the phone), and one of an unknown type", async () => {
    const h = await startHub();
    const a = await openClient(h.port, "mac");
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}/sync`);
    await new Promise((r) => ws.addEventListener("open", r));
    ws.send(JSON.stringify({ t: "hello", device: "phone", after: 0 }));
    const at = "2026-10-14T12:05:00.000Z";
    ws.send(
      JSON.stringify({
        t: "push",
        events: [
          { id: "P1", type: "create", at, actor: "you", device: "phone", data: { entry: "p", text: "from phone" } },
        ],
      }),
    );
    ws.send(
      JSON.stringify({
        t: "push",
        events: [{ id: "P2", type: "levitate", at, actor: "you", device: "phone", data: {} }],
      }),
    );
    ws.send(
      JSON.stringify({
        t: "push",
        events: [
          { id: "P3", type: "create", at, actor: "you", device: "phone", data: { entry: "q", text: "after it" } },
        ],
      }),
    );
    await until(() => texts(a).length === 2);
    ws.close();
    expect(texts(a)).toEqual(["from phone", "after it"]);
  }, 15_000);

  it("stops syncing and preserves local data if the hub log id changes", async () => {
    const h1 = await startHub();
    const port = h1.port;
    const states: string[] = [];
    const a = new SyncLog({
      device: "mac",
      hub: `ws://127.0.0.1:${port}/sync`,
      storage: memoryStorage(),
      waitForSync: true,
      onStatus: (s) => states.push(s.state),
    });
    await a.open();
    cleanup.push(() => {
      a.close();
      return Promise.resolve();
    });
    a.append([createEv("mac", "kept")]);
    await until(() => a.status.pending === 0);
    await h1.close();
    await until(() => a.status.state === "offline");
    const h2 = await startHub(port);
    const other = await openClient(h2.port, "other");
    other.append([createEv("other", "new-hub-fact")]);
    await until(() => other.status.pending === 0);
    const before = states.length;
    a.reconnectNow();
    await until(() => states.slice(before).includes("online") && a.status.state === "offline");
    expect(texts(a)).toEqual(["kept"]);
  }, 15_000);
});
