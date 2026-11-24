// LiveStore clients syncing through a real hub (docs/livestore.md): what one device commits the
// other sees, in one order; a device that was behind rebases onto what came between; a fact from a
// device outside LiveStore (the phone) comes in like any other.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeAdapter } from "@livestore/adapter-node";
import { createStorePromise, queryDb, type Store } from "@livestore/livestore";
import { createHub, type Hub } from "../../../../../hub/src/hub";
import { events, facts, schema } from "./schema";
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

let n = 0;
const create = (device: string, text: string) =>
  events.create({
    id: `F${String(++n)}`,
    v: 1,
    at: new Date().toISOString(),
    actor: "you",
    device,
    data: { entry: text, text },
  });

const rows = (s: Store<typeof schema>, query: string): unknown[] => {
  const got: unknown = s.query({ query, bindValues: {} });
  return Array.isArray(got) ? got : [];
};

const texts = (s: Store<typeof schema>) =>
  rows(s, "select data from facts order by rowid").map((f: unknown) => {
    const d: unknown = JSON.parse(typeof f === "object" && f !== null && "data" in f ? String(f.data) : "{}");
    return typeof d === "object" && d !== null && "text" in d ? d.text : "?";
  });

async function until(pred: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !pred(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(pred()).toBe(true);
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
    const at = new Date().toISOString();
    const data = { entry: "p", text: "from the phone" };
    ws.send(
      JSON.stringify({
        t: "push",
        events: [{ id: "P1", type: "create", v: 1, at, actor: "you", device: "phone", data }],
      }),
    );
    ws.send(
      JSON.stringify({
        t: "push",
        events: [{ id: "P2", type: "levitate", v: 1, at, actor: "you", device: "phone", data: {} }],
      }),
    );
    await until(() => texts(a).length === 2);
    ws.close();
    const rows = a.query(queryDb(facts.select()));
    expect(rows.map((r) => [r.id, r.type, r.device])).toEqual([
      ["P1", "create", "phone"],
      ["P2", "levitate", "phone"],
    ]);
  }, 20_000);
});
