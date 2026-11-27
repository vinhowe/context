import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHub, type Hub } from "./hub.js";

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
      issueId: "i-11aa22",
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
    expect(state.issues[0]?.id).toBe("i-11aa22");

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
});
