import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IssueStore } from "@context/issues";
import { afterEach, describe, expect, it } from "vitest";
import { createHub, type Hub } from "./hub.ts";

const dirs: string[] = [];
const hubs: Hub[] = [];

afterEach(async () => {
  await Promise.all(hubs.splice(0).map((h) => h.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function startHub() {
  const dir = mkdtempSync(join(tmpdir(), "hub-issues-"));
  const issuesDir = mkdtempSync(join(tmpdir(), "hub-issues-store-"));
  dirs.push(dir, issuesDir);
  const h = await createHub({ dir, issuesDir, port: 0, host: "127.0.0.1", log: () => undefined });
  hubs.push(h);
  return { base: `http://127.0.0.1:${h.port}`, dir, issuesDir };
}

describe("hub /issues/* doorway", () => {
  it("pushes, deduplicates, and pulls ops without touching hub.db personal events", async () => {
    const { base } = await startHub();
    const op = {
      opId: "op-1",
      at: "2026-11-26T12:00:00Z",
      actor: "vin",
      device: "photon",
      issueId: "ctx-11aa22",
      type: "create",
      title: "Sidebar clips on narrow strip",
      app: "sidebar",
    };

    const push1 = (await fetch(`${base}/issues/ops`, {
      method: "POST",
      body: JSON.stringify({ ops: [op, { invalid: true }] }),
    }).then((r) => r.json())) as { accepted: string[]; cursor: number };
    expect(push1).toEqual({ accepted: ["op-1"], cursor: 1 });

    // Resending the same op is idempotent.
    const push2 = (await fetch(`${base}/issues/ops`, {
      method: "POST",
      body: JSON.stringify({ ops: [op] }),
    }).then((r) => r.json())) as { accepted: string[]; cursor: number };
    expect(push2).toEqual({ accepted: ["op-1"], cursor: 1 });

    const pulled = (await fetch(`${base}/issues/ops?after=0`).then((r) => r.json())) as {
      ops: { opId: string }[];
      cursor: number;
    };
    expect(pulled.cursor).toBe(1);
    expect(pulled.ops.map((o) => o.opId)).toEqual(["op-1"]);

    const state = (await fetch(`${base}/issues/state`).then((r) => r.json())) as {
      issues: { id: string; title: string }[];
      cursor: number;
    };
    expect(state.issues).toHaveLength(1);
    expect(state.issues[0]?.id).toBe("ctx-11aa22");

    // Personal notes log stays completely empty.
    const health = (await fetch(`${base}/health`).then((r) => r.json())) as { events: number };
    expect(health.events).toBe(0);
  });

  it("stores issue attachments separately from personal hub assets", async () => {
    const { base } = await startHub();
    const bytes = Buffer.from("ipad-screenshot");
    const sha = createHash("sha256").update(bytes).digest("hex");

    expect((await fetch(`${base}/issues/assets/${sha}.png`, { method: "HEAD" })).status).toBe(404);
    expect((await fetch(`${base}/issues/assets/${"0".repeat(64)}.png`, { method: "PUT", body: bytes })).status).toBe(
      400,
    );
    expect((await fetch(`${base}/issues/assets/${sha}.png`, { method: "PUT", body: bytes })).status).toBe(201);

    const got = await fetch(`${base}/issues/assets/${sha}.png`);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await got.arrayBuffer()).equals(bytes)).toBe(true);

    // Not leaked into personal /assets/ store.
    expect((await fetch(`${base}/assets/${sha}.png`, { method: "HEAD" })).status).toBe(404);
  });

  it("serves video issue attachments with video MIME types and HTTP Range 206 support", async () => {
    const { base } = await startHub();
    const bytes = Buffer.from("0123456789abcdef");
    const sha = createHash("sha256").update(bytes).digest("hex");

    expect((await fetch(`${base}/issues/assets/${sha}.webm`, { method: "PUT", body: bytes })).status).toBe(201);

    const full = await fetch(`${base}/issues/assets/${sha}.webm`);
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("video/webm");
    expect(full.headers.get("accept-ranges")).toBe("bytes");

    const partial = await fetch(`${base}/issues/assets/${sha}.webm`, { headers: { range: "bytes=4-9" } });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe("bytes 4-9/16");
    expect(partial.headers.get("content-length")).toBe("6");
    expect(await partial.text()).toBe("456789");

    const suffix = await fetch(`${base}/issues/assets/${sha}.webm`, { headers: { range: "bytes=-4" } });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get("content-range")).toBe("bytes 12-15/16");
    expect(await suffix.text()).toBe("cdef");

    const oob = await fetch(`${base}/issues/assets/${sha}.webm`, { headers: { range: "bytes=99-120" } });
    expect(oob.status).toBe(416);
    expect(oob.headers.get("content-range")).toBe("bytes */16");
  });

  it("syncs human copy approval ops alongside issues in /issues/state", async () => {
    const { base } = await startHub();
    const copyOp = {
      opId: "op-copy-1",
      at: "2026-11-26T12:05:00Z",
      actor: "vin",
      device: "photon",
      type: "copy",
      copyId: "sidebar.mode.normal",
      status: "approved",
      template: "Normal",
      app: "sidebar",
    };

    const res = (await fetch(`${base}/issues/ops`, {
      method: "POST",
      body: JSON.stringify({ ops: [copyOp] }),
    }).then((r) => r.json())) as { accepted: string[]; cursor: number };
    expect(res).toEqual({ accepted: ["op-copy-1"], cursor: 1 });

    const state = (await fetch(`${base}/issues/state`).then((r) => r.json())) as {
      issues: unknown[];
      copy: { copyId: string; status: string; template?: string }[];
      cursor: number;
    };
    expect(state.issues).toEqual([]);
    expect(state.copy).toHaveLength(1);
    expect(state.copy[0]).toMatchObject({ copyId: "sidebar.mode.normal", status: "approved", template: "Normal" });
  });

  it("streams initial ops, HTTP pushes, and direct disk CLI writes over SSE", async () => {
    const { base, issuesDir } = await startHub();
    const ac = new AbortController();
    const res = await fetch(`${base}/issues/stream?after=0`, { signal: ac.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");

    const body = res.body as ReadableStream<Uint8Array> | null;
    if (!body) throw new Error("missing SSE body");
    const reader = body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    async function nextEvent(): Promise<{ ops: { opId: string }[]; cursor: number }> {
      if (!buf.includes("\n\n")) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("stream closed early");
        buf += dec.decode(chunk.value, { stream: true });
        return nextEvent();
      }
      const idx = buf.indexOf("\n\n");
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const line = frame.split("\n").find((l) => l.startsWith("data: "));
      if (!line) return nextEvent();
      return JSON.parse(line.slice("data: ".length)) as { ops: { opId: string }[]; cursor: number };
    }

    expect(await nextEvent()).toEqual({ ops: [], cursor: 0 });

    // 1. Live HTTP POST push
    await fetch(`${base}/issues/ops`, {
      method: "POST",
      body: JSON.stringify({
        ops: [
          {
            opId: "op-sse-1",
            at: "2026-11-27T12:00:00Z",
            actor: "vin",
            device: "photon",
            issueId: "i-aa11bb",
            type: "create",
            title: "Live push test",
          },
        ],
      }),
    });
    const ev1 = await nextEvent();
    expect(ev1.cursor).toBe(1);
    expect(ev1.ops.map((o) => o.opId)).toEqual(["op-sse-1"]);

    // 2. Direct disk write (simulating a CLI agent running `pnpm issue start` in another worktree)
    const cliStore = new IssueStore(issuesDir);
    cliStore.append([
      {
        opId: "op-sse-2",
        at: "2026-11-27T12:01:00Z",
        actor: "claude",
        device: "neutron",
        issueId: "i-aa11bb",
        type: "update",
        status: "in_progress",
        claim: { branch: "feat/sse" },
      },
    ]);
    const ev2 = await nextEvent();
    expect(ev2.cursor).toBe(2);
    expect(ev2.ops.map((o) => o.opId)).toEqual(["op-sse-2"]);

    ac.abort();
    await reader.cancel().catch(() => undefined);
  });
});
