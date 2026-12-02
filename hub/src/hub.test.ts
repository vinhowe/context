import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createHub, type Hub, type HubEvent, type HubMessage } from "./hub.ts";

const dirs: string[] = [];
const hubs: Hub[] = [];
afterEach(async () => {
  await Promise.all(hubs.splice(0).map((h) => h.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function hub(dir?: string): Promise<{ hub: Hub; dir: string; base: string }> {
  const d = dir ?? mkdtempSync(join(tmpdir(), "hub-"));
  if (!dir) dirs.push(d);
  const h = await createHub({ dir: d, port: 0, host: "127.0.0.1", log: quiet });
  hubs.push(h);
  return { hub: h, dir: d, base: `127.0.0.1:${h.port}` };
}

const quiet = (): void => undefined;
const text = (raw: WebSocket.RawData) =>
  (Array.isArray(raw) ? Buffer.concat(raw) : raw instanceof ArrayBuffer ? Buffer.from(raw) : raw).toString("utf8");

const ev = (id: string, type = "create"): HubEvent & { data: object } => ({
  id,
  at: `2026-10-03T10:00:0${id.length}Z`,
  type,
  data: {},
});

/** A device: connects, says hello, collects what it hears. */
async function device(base: string, name: string, after = 0) {
  const ws = new WebSocket(`ws://${base}/sync`);
  const heard: HubMessage[] = [];
  const waiters = new Set<() => void>();
  ws.on("message", (raw) => {
    heard.push(JSON.parse(text(raw)) as HubMessage);
    for (const wake of [...waiters]) wake();
  });
  await new Promise((r) => ws.on("open", r));
  ws.send(JSON.stringify({ t: "hello", device: name, after }));
  const until = (pred: () => boolean): Promise<void> => {
    if (pred()) return Promise.resolve();
    return new Promise((resolve) => {
      const check = (): void => {
        if (!pred()) return;
        waiters.delete(check);
        resolve();
      };
      waiters.add(check);
    });
  };
  const received = () => heard.flatMap((m) => (m.t === "events" ? m.events.map((e) => e.id) : []));
  const lastSeq = () => Math.max(0, ...heard.map((m) => (m.t === "events" ? m.seq : 0)));
  return {
    ws,
    heard,
    until,
    received,
    lastSeq,
    push: (events: HubEvent[], after?: number) => ws.send(JSON.stringify({ t: "push", events, after })),
  };
}

describe("hub", () => {
  it("relays one device's events to the others, live, and acknowledges them", async () => {
    const { base } = await hub();
    const a = await device(base, "a");
    const b = await device(base, "b");
    a.push([ev("e1"), ev("e2")]);
    await b.until(() => b.received().length === 2);
    await a.until(() => a.heard.some((m) => m.t === "ack"));
    expect(a.heard.find((m) => m.t === "ack")).toEqual({ t: "ack", ids: ["e1", "e2"] });
    expect(b.lastSeq()).toBe(2);
    a.ws.close();
    b.ws.close();
  });

  it("resending is harmless: stored once, acknowledged again", async () => {
    const { base } = await hub();
    const a = await device(base, "a");
    a.push([ev("e1")]);
    a.push([ev("e1"), ev("e2")]);
    await a.until(() => a.heard.filter((m) => m.t === "ack").length === 2);
    expect(a.received()).toEqual(["e1", "e2"]);
    const health = (await fetch(`http://${base}/health`).then((r) => r.json())) as { events: number };
    expect(health.events).toBe(2);
    a.ws.close();
  });

  it("a device catching up gets only what's after its last seq, and it survives a restart", async () => {
    const first = await hub();
    const a = await device(first.base, "a");
    a.push([ev("e1"), ev("e2"), ev("e3")]);
    await a.until(() => a.received().length === 3);
    a.ws.close();
    await first.hub.close();
    hubs.splice(hubs.indexOf(first.hub), 1);

    const again = await hub(first.dir);
    const b = await device(again.base, "b", 2);
    await b.until(() => b.received().length === 1);
    expect(b.received()).toEqual(["e3"]);
    expect(b.lastSeq()).toBe(3);
    b.ws.close();
  });

  it("names its log on every batch, even with nothing new; the name lasts until the log starts again", async () => {
    const first = await hub();
    const a = await device(first.base, "a");
    await a.until(() => a.heard.length === 1);
    const named = a.heard[0];
    expect(named).toMatchObject({ t: "events", events: [], seq: 0 });
    const name = named?.t === "events" ? named.hub : "";
    expect(name).not.toBe("");
    a.push([ev("e1")]);
    await a.until(() => a.received().length === 1);
    expect(a.heard.every((m) => m.t !== "events" || m.hub === name)).toBe(true);
    a.ws.close();
    await first.hub.close();
    hubs.splice(hubs.indexOf(first.hub), 1);

    const again = await hub(first.dir);
    const health = (await fetch(`http://${again.base}/health`).then((r) => r.json())) as { hub: string };
    expect(health.hub).toBe(name);
    const other = await hub();
    const elsewhere = (await fetch(`http://${other.base}/events?after=0`).then((r) => r.json())) as { hub: string };
    expect(elsewhere.hub).not.toBe(name);
  });

  it("takes a push that says where it follows only if nothing came between", async () => {
    const { base } = await hub();
    const a = await device(base, "a");
    const b = await device(base, "b");
    await a.until(() => a.heard.length > 0);
    a.push([ev("a1"), ev("a2")], 0);
    await a.until(() => a.heard.some((m) => m.t === "ack"));
    b.push([ev("b1")], 0); // b hadn't heard a's
    await b.until(() => b.heard.some((m) => m.t === "behind"));
    expect(b.heard.find((m) => m.t === "behind")).toEqual({ t: "behind", seq: 2, after: 0 });
    b.push([ev("b1")], 2);
    await b.until(() => b.received().includes("b1"));
    expect(b.received()).toEqual(["a1", "a2", "b1"]);
    expect(b.lastSeq()).toBe(3);
    a.push([ev("a1")], 3); // held already: its place would be wrong
    await a.until(() => a.heard.some((m) => m.t === "error"));
    expect(a.received()).toEqual(["a1", "a2", "b1"]);
  });

  it("refuses things that aren't events", async () => {
    const { base } = await hub();
    const res = await fetch(`http://${base}/events`, {
      method: "POST",
      body: JSON.stringify({ events: [{ nope: true }, ev("ok")] }),
    }).then((r) => r.json());
    expect(res).toEqual({ ids: ["ok"], seq: 1 });
    const got = (await fetch(`http://${base}/events?after=0`).then((r) => r.json())) as { events: HubEvent[] };
    expect(got.events.map((e: HubEvent) => e.id)).toEqual(["ok"]);
  });

  it("refuses a batch with a fact from an old client (with a v), storing none of it", async () => {
    const { base } = await hub();
    const res = await fetch(`http://${base}/events`, {
      method: "POST",
      body: JSON.stringify({ events: [ev("new"), { ...ev("old"), v: 1 }] }),
    });
    expect(res.status).toBe(400);
    const got = (await fetch(`http://${base}/events?after=0`).then((r) => r.json())) as { events: HubEvent[] };
    expect(got.events).toEqual([]);
  });

  it("stores assets by content hash", async () => {
    const { base } = await hub();
    const bytes = Buffer.from("not really a png");
    const sha = createHash("sha256").update(bytes).digest("hex");
    expect((await fetch(`http://${base}/assets/${sha}.png`, { method: "HEAD" })).status).toBe(404);
    expect((await fetch(`http://${base}/assets/${"0".repeat(64)}.png`, { method: "PUT", body: bytes })).status).toBe(
      400,
    );
    expect((await fetch(`http://${base}/assets/${sha}.png`, { method: "PUT", body: bytes })).status).toBe(201);
    const got = await fetch(`http://${base}/assets/${sha}.png`);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await got.arrayBuffer()).equals(bytes)).toBe(true);

    const avifBytes = Buffer.from("\x00\x00\x00\x1cftypavif\x00\x00\x00\x00mif1avifMA1B", "latin1");
    const avifSha = createHash("sha256").update(avifBytes).digest("hex");
    expect((await fetch(`http://${base}/assets/${avifSha}.avif`, { method: "PUT", body: avifBytes })).status).toBe(201);
    const gotAvif = await fetch(`http://${base}/assets/${avifSha}.avif`);
    expect(gotAvif.headers.get("content-type")).toBe("image/avif");
    expect(Buffer.from(await gotAvif.arrayBuffer()).equals(avifBytes)).toBe(true);
  });
});
