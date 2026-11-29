import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHub, type Hub } from "./hub.js";
import {
  normalizeOpDevice,
  resolveDeploymentDevice,
  type TailscaleRequestLike,
  TailscaleResolver,
} from "./tailscale.js";

const dirs: string[] = [];
const servers: Server[] = [];
const hubs: Hub[] = [];

afterEach(async () => {
  await Promise.all(hubs.splice(0).map((h) => h.close()));
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function startMockTailscaled(
  responses: Record<string, { status?: number; body: unknown }>,
): Promise<{ socketPath: string; seenUrls: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "hub-ts-sock-"));
  dirs.push(dir);
  const socketPath = join(dir, "tailscaled.sock");
  const seenUrls: string[] = [];
  const srv = createServer((req, res) => {
    const rawUrl = req.url ?? "";
    seenUrls.push(rawUrl);
    const parsed = new URL(rawUrl, "http://local-tailscaled.sock");
    const addr = parsed.searchParams.get("addr") ?? "";
    const match = responses[addr];
    if (!match) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(match.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify(match.body));
  });
  await new Promise<void>((resolve) => srv.listen(socketPath, resolve));
  servers.push(srv);
  return { socketPath, seenUrls };
}

function fakeReq(remoteAddress: string, headers: Record<string, string> = {}): TailscaleRequestLike {
  return {
    headers,
    socket: { remoteAddress },
  };
}

describe("TailscaleResolver (HTTP over Unix domain socket)", () => {
  it("resolves loopback X-Forwarded-For via UDS WhoIs and caches subsequent lookups", async () => {
    const { socketPath, seenUrls } = await startMockTailscaled({
      "100.64.0.12:0": {
        body: {
          Node: { ComputedName: "muon.tailnet.ts.net.", StableID: "nMuOn123", Hostinfo: { Hostname: "iPad" } },
          UserProfile: { LoginName: "user@github" },
        },
      },
    });
    const resolver = new TailscaleResolver({ socketPath, localHostname: "neutron" });
    const req = fakeReq("::ffff:127.0.0.1", { "x-forwarded-for": "100.64.0.12, 127.0.0.1" });

    const first = await resolver.resolveRequest(req);
    expect(first).toEqual({
      deviceName: "muon",
      stableId: "nMuOn123",
      loginName: "user@github",
      source: "tailscale",
    });
    expect(seenUrls).toHaveLength(1);

    // Cached for 30s; second call does not hit the socket.
    const second = await resolver.resolveRequest(req);
    expect(second).toEqual(first);
    expect(seenUrls).toHaveLength(1);
  });

  it("ignores spoofed X-Forwarded-For on non-loopback peers and rejects Funnel requests", async () => {
    const { socketPath, seenUrls } = await startMockTailscaled({
      "100.64.0.7:0": {
        body: { Node: { Hostinfo: { Hostname: "photon.local" }, StableID: "nPh1" } },
      },
    });
    const resolver = new TailscaleResolver({ socketPath, localHostname: "neutron" });

    const direct = await resolver.resolveRequest(fakeReq("100.64.0.7", { "x-forwarded-for": "100.64.0.99" }));
    expect(direct).toEqual({ deviceName: "photon", stableId: "nPh1", source: "tailscale" });
    expect(seenUrls).toEqual(["/localapi/v0/whois?addr=100.64.0.7%3A0"]);

    const funnel = await resolver.resolveRequest(
      fakeReq("127.0.0.1", { "x-forwarded-for": "100.64.0.7", "tailscale-funnel-request": "?1" }),
    );
    expect(funnel).toBeNull();
  });

  it("uses local hostname for plain loopback and fails open when socket is missing", async () => {
    const resolver = new TailscaleResolver({
      socketPath: join(tmpdir(), "definitely-missing-tailscaled.sock"),
      localHostname: "neutron.local",
    });

    expect(await resolver.resolveRequest(fakeReq("127.0.0.1"))).toEqual({
      deviceName: "neutron",
      stableId: "",
      source: "local",
    });
    expect(await resolver.resolveRequest(fakeReq("100.64.0.88"))).toBeNull();
  });

  it("normalizes generic/drifted devices in POST /issues/deployments and POST /issues/ops", async () => {
    const { socketPath } = await startMockTailscaled({
      "100.64.0.21:0": { body: { Node: { ComputedName: "muon", StableID: "nMuOn" } } },
      "100.64.0.22:0": { body: { Node: { ComputedName: "photon", StableID: "nPh" } } },
    });
    const dir = mkdtempSync(join(tmpdir(), "hub-ts-int-"));
    const issuesDir = mkdtempSync(join(tmpdir(), "hub-ts-issues-"));
    dirs.push(dir, issuesDir);
    const tailscale = new TailscaleResolver({ socketPath, localHostname: "neutron" });
    const hub = await createHub({ dir, issuesDir, port: 0, host: "127.0.0.1", log: () => undefined, tailscale });
    hubs.push(hub);
    const base = `http://127.0.0.1:${hub.port}`;

    // iPad claiming "ipad" over tailscale serve resolves to "muon".
    const depMuon = (await fetch(`${base}/issues/deployments`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "100.64.0.21" },
      body: JSON.stringify({ app: "canvas-ipad", device: "ipad", runningSha: "abcdef1" }),
    }).then((r) => r.json())) as { deployment: { device?: string } };
    expect(depMuon.deployment.device).toBe("muon");

    // Mac claiming drifted "photon-6" resolves to "photon".
    const depPhoton = (await fetch(`${base}/issues/deployments`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "100.64.0.22" },
      body: JSON.stringify({ app: "sidebar", device: "photon-6", runningSha: "abcdef2" }),
    }).then((r) => r.json())) as { deployment: { device?: string } };
    expect(depPhoton.deployment.device).toBe("photon");

    // Ops with generic/drifted device names are normalized; explicit canonical device names are kept.
    await fetch(`${base}/issues/ops`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "100.64.0.22" },
      body: JSON.stringify({
        ops: [
          {
            opId: "op-a",
            at: "2026-11-28T12:00:00Z",
            actor: "vin",
            device: "agents-ui",
            issueId: "i-aa1111",
            type: "create",
            title: "One",
          },
          {
            opId: "op-b",
            at: "2026-11-28T12:00:01Z",
            actor: "vin",
            device: "photon-6",
            issueId: "i-aa1112",
            type: "create",
            title: "Two",
          },
          {
            opId: "op-c",
            at: "2026-11-28T12:00:02Z",
            actor: "vin",
            device: "muon",
            issueId: "i-aa1113",
            type: "create",
            title: "Three",
          },
        ],
      }),
    });
    const pulled = (await fetch(`${base}/issues/ops?after=0`).then((r) => r.json())) as {
      ops: { opId: string; device: string }[];
    };
    expect(pulled.ops.map((o) => [o.opId, o.device])).toEqual([
      ["op-a", "photon"],
      ["op-b", "photon"],
      ["op-c", "muon"],
    ]);

    // Pure helper checks.
    const localPeer = { deviceName: "neutron", stableId: "", source: "local" as const };
    expect(resolveDeploymentDevice("photon", localPeer)).toBe("photon");
    expect(resolveDeploymentDevice(undefined, localPeer)).toBe("neutron");
    expect(normalizeOpDevice({ device: "web" }, localPeer)).toEqual({ device: "neutron" });
  });
});
