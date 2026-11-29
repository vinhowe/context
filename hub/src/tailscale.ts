// Tailscale LocalAPI WhoIs resolver over /run/tailscale/tailscaled.sock with 30s IP cache.
// Resolves connecting devices to their canonical tailnet name ("muon", "photon", "neutron")
// and fails open cleanly when tailscaled.sock is absent or slow.
import { request as httpRequest, type IncomingMessage } from "node:http";
import { hostname as osHostname } from "node:os";

const DEFAULT_TAILSCALE_SOCKET = "/run/tailscale/tailscaled.sock";

const DEFAULT_CACHE_TTL_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 500;
const MAX_CACHE_ENTRIES = 256;
const MAX_RESPONSE_BYTES = 64 * 1024;
const GENERIC_DEVICES = new Set(["ipad", "web", "agents-ui", "unknown", "local", "localhost", "browser", "client"]);
const DRIFTED_DEVICE_RE = /^[a-z0-9][a-z0-9_-]*-\d+$/i;

export interface TailscalePeer {
  readonly deviceName: string;
  readonly stableId: string;
  readonly loginName?: string;
  readonly source: "tailscale" | "local";
}

export interface TailscaleResolverOptions {
  socketPath?: string;
  cacheTtlMs?: number;
  timeoutMs?: number;
  localHostname?: string | null;
}

interface CacheEntry {
  readonly expiresAt: number;
  readonly peer: TailscalePeer | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function normalizeIp(raw: string | undefined): string | null {
  if (!raw) return null;
  let ip = raw.trim();
  if (!ip) return null;
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  if (ip.toLowerCase().startsWith("::ffff:")) ip = ip.slice("::ffff:".length);
  return ip || null;
}

function isLoopbackIp(ip: string): boolean {
  return ip === "::1" || ip === "127.0.0.1" || ip.startsWith("127.");
}

function normalizeDeviceName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const short = raw.trim().replace(/\.+$/, "").split(".")[0]?.trim() ?? "";
  return short || null;
}

function firstForwardedIp(req: Pick<IncomingMessage, "headers">): string | null {
  const raw = req.headers["x-forwarded-for"];
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (typeof header !== "string") return null;
  return normalizeIp(header.split(",")[0]);
}

function whoIsAddrParam(ip: string): string {
  return ip.includes(":") ? `[${ip}]:0` : `${ip}:0`;
}

function trimmedString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function nonEmptyTrimmed(raw: string | undefined): string | undefined {
  const s = raw?.trim();
  return s !== undefined && s.length > 0 ? s : undefined;
}

function resolveSocketPath(explicit?: string): string {
  return explicit ?? nonEmptyTrimmed(process.env.TAILSCALE_SOCKET) ?? DEFAULT_TAILSCALE_SOCKET;
}

function resolveLocalHostname(opts?: TailscaleResolverOptions): string | null {
  const raw = opts && "localHostname" in opts ? opts.localHostname : osHostname();
  return normalizeDeviceName(raw);
}

function extractNodeDeviceName(node: Record<string, unknown>): string | null {
  const hostinfo = isRecord(node.Hostinfo) ? node.Hostinfo : null;
  return normalizeDeviceName(node.ComputedName) ?? normalizeDeviceName(hostinfo?.Hostname);
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseWhoIsJson(raw: string): TailscalePeer | null {
  const parsed = parseJsonRecord(raw);
  if (!parsed || !isRecord(parsed.Node)) return null;
  const deviceName = extractNodeDeviceName(parsed.Node);
  if (!deviceName) return null;
  const profile = isRecord(parsed.UserProfile) ? parsed.UserProfile : null;
  const login = trimmedString(profile?.LoginName);
  return {
    deviceName,
    stableId: trimmedString(parsed.Node.StableID),
    ...(login ? { loginName: login } : {}),
    source: "tailscale",
  };
}

function queryWhoIsUnix(socketPath: string, ip: string, timeoutMs: number): Promise<TailscalePeer | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (peer: TailscalePeer | null): void => {
      if (settled) return;
      settled = true;
      resolve(peer);
    };
    const path = `/localapi/v0/whois?addr=${encodeURIComponent(whoIsAddrParam(ip))}`;
    const req = httpRequest({ socketPath, path, headers: { host: "local-tailscaled.sock" } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return finish(null);
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_RESPONSE_BYTES) {
          req.destroy();
          finish(null);
        } else chunks.push(chunk);
      });
      res.on("end", () => finish(parseWhoIsJson(Buffer.concat(chunks).toString("utf8"))));
      res.on("error", () => finish(null));
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(null);
    });
    req.on("error", () => finish(null));
    req.end();
  });
}

export interface TailscaleRequestLike {
  readonly headers: IncomingMessage["headers"];
  readonly socket: { readonly remoteAddress?: string | undefined };
}

export class TailscaleResolver {
  private readonly socketPath: string;
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private readonly localHostname: string | null;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(opts?: TailscaleResolverOptions) {
    this.socketPath = resolveSocketPath(opts?.socketPath);
    this.cacheTtlMs = opts?.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.localHostname = resolveLocalHostname(opts);
  }

  async resolveRequest(req: TailscaleRequestLike): Promise<TailscalePeer | null> {
    if ("tailscale-funnel-request" in req.headers) return null;
    const remoteIp = normalizeIp(req.socket.remoteAddress);
    if (!remoteIp) return null;
    if (isLoopbackIp(remoteIp)) {
      const forwarded = firstForwardedIp(req);
      if (!forwarded || isLoopbackIp(forwarded)) return this.localPeer();
      return this.resolveIp(forwarded);
    }
    return this.resolveIp(remoteIp);
  }

  async resolveIp(rawIp: string): Promise<TailscalePeer | null> {
    const ip = normalizeIp(rawIp);
    if (!ip) return null;
    const now = Date.now();
    const hit = this.cache.get(ip);
    if (hit && hit.expiresAt > now) return hit.peer;
    const peer = await queryWhoIsUnix(this.socketPath, ip, this.timeoutMs);
    this.storeCache(ip, peer, now);
    return peer;
  }

  private localPeer(): TailscalePeer | null {
    if (!this.localHostname) return null;
    return { deviceName: this.localHostname, stableId: "", source: "local" };
  }

  private storeCache(ip: string, peer: TailscalePeer | null, now: number): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      for (const [k, v] of this.cache) {
        if (v.expiresAt <= now) this.cache.delete(k);
      }
      if (this.cache.size >= MAX_CACHE_ENTRIES) this.cache.clear();
    }
    this.cache.set(ip, { expiresAt: now + this.cacheTtlMs, peer });
  }
}

/** True when a client-claimed device label is missing, generic, or a macOS mDNS drifted name (`photon-6`). */
function isGenericOrDriftedDevice(claimed: string | undefined): boolean {
  const trimmed = claimed?.trim();
  if (!trimmed) return true;
  if (GENERIC_DEVICES.has(trimmed.toLowerCase())) return true;
  return DRIFTED_DEVICE_RE.test(trimmed);
}

/** Choose the canonical device name for a deployment report. */
export function resolveDeploymentDevice(
  claimed: string | undefined,
  peer: TailscalePeer | null | undefined,
): string | undefined {
  const clean = nonEmptyTrimmed(claimed);
  if (!peer) return clean;
  if (peer.source === "tailscale") return peer.deviceName;
  return isGenericOrDriftedDevice(clean) ? peer.deviceName : clean;
}

/** Normalize generic or drifted `op.device` fields on incoming `/issues/ops` payloads. */
export function normalizeOpDevice(op: unknown, peer: TailscalePeer | null | undefined): unknown {
  if (!peer || !isRecord(op)) return op;
  const claimed = typeof op.device === "string" ? op.device : undefined;
  if (!isGenericOrDriftedDevice(claimed)) return op;
  return { ...op, device: peer.deviceName };
}
