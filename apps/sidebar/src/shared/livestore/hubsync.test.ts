// LiveStore clients syncing through a real hub (docs/livestore.md): what one device commits the
// other sees, in one order; a device that was behind rebases onto what came between; a fact from a
// device outside LiveStore (the phone) comes in like any other.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeAdapter } from "@livestore/adapter-node";
import { createStorePromise, type Store } from "@livestore/livestore";
import { createHub, type Hub } from "../../../../../hub/src/hub";
import { events, schema } from "./schema";
import { makeHubSync } from "./hubsync";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

async function hub(): Promise<Hub> {
  const dir = mkdtempSync(join(tmpdir(), "hub-"));
  const h = await createHub({ dir, port: 0, host: "127.0.0.1", log: () => undefined });
  cleanup.push(async () => {
    await h.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return h;
}

async function device(h: Hub, name: string): Promise<Store<typeof schema>> {
  const adapter = makeAdapter({
    storage: { type: "in-memory" },
    clientId: name,
    sync: { backend: makeHubSync({ url: `ws://127.0.0.1:${h.port}/sync` }) },
  });
  const store = await createStorePromise({ adapter, schema, storeId: "threads", disableDevtools: true });
  cleanup.push(() => store.shutdownPromise());
  return store;
}

const BASE_AT_MS = Date.parse("2026-10-14T12:00:00.000Z");
let n = 0;
const create = (device: string, text: string) =>
  events.create({
    id: `F${String(++n)}`,
    at: new Date(BASE_AT_MS + n * 1000).toISOString(),
    actor: "you",
    device,
    data: { entry: text, text },
  });

const rows = (s: Store<typeof schema>, query: string): unknown[] => {
  const got: unknown = s.query({ query, bindValues: {} });
  return Array.isArray(got) ? got : [];
};

/** Each entry's text, in the order made (the hub's). */
const texts = (s: Store<typeof schema>) =>
  rows(s, "select text from entries order by rowid").map((f: unknown) =>
    typeof f === "object" && f !== null && "text" in f ? String(f.text) : "?",
  );

async function until(pred: () => boolean): Promise<void> {
  await vi.waitFor(
    () => {
      expect(pred()).toBe(true);
    },
    { timeout: 6_000, interval: 20 },
  );
}

describe("LiveStore over the hub", () => {
  it("carries one device's facts to another, in the hub's order", async () => {
    const h = await hub();
    const a = await device(h, "mac");
    const b = await device(h, "panel");
    a.commit(create("mac", "one"), create("mac", "two"));
    await until(() => texts(b).length === 2);
    b.commit(create("panel", "three"));
    await until(() => texts(a).length === 3);
    expect(texts(a)).toEqual(["one", "two", "three"]);
    expect(texts(b)).toEqual(["one", "two", "three"]);
    expect(a.syncStatus().isSynced).toBe(true);
  }, 20_000);

  it("rebases a device's own facts onto what came between, so both end the same", async () => {
    const h = await hub();
    const a = await device(h, "mac");
    const b = await device(h, "panel");
    a.commit(create("mac", "a1"));
    b.commit(create("panel", "b1"));
    a.commit(create("mac", "a2"));
    await until(
      () => texts(a).length === 3 && texts(b).length === 3 && a.syncStatus().isSynced && b.syncStatus().isSynced,
    );
    expect(texts(a)).toEqual(texts(b));
  }, 20_000);

  it("takes in a fact pushed the old way (the phone), and one of a type it doesn't know", async () => {
    const h = await hub();
    const a = await device(h, "mac");
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}/sync`);
    await new Promise((r) => ws.addEventListener("open", r));
    ws.send(JSON.stringify({ t: "hello", device: "phone", after: 0 }));
    const at = "2026-10-14T12:05:00.000Z";
    const data = { entry: "p", text: "from the phone" };
    ws.send(
      JSON.stringify({
        t: "push",
        events: [{ id: "P1", type: "create", at, actor: "you", device: "phone", data }],
      }),
    );
    ws.send(
      JSON.stringify({
        t: "push",
        events: [{ id: "P2", type: "levitate", at, actor: "you", device: "phone", data: {} }],
      }),
    );
    // (One after the unknown one: it doesn't stop the log.)
    const after = { entry: "q", text: "after it" };
    ws.send(
      JSON.stringify({
        t: "push",
        events: [{ id: "P3", type: "create", at, actor: "you", device: "phone", data: after }],
      }),
    );
    await until(() => texts(a).length === 2);
    ws.close();
    expect(texts(a)).toEqual(["from the phone", "after it"]);
  }, 20_000);
});
