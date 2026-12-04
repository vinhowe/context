import { canvasApiUrl, getCanvasHostConfig } from "./host-config.ts";
import { deleteCachedSnapshot, loadCachedSnapshot, saveCachedSnapshot } from "./snapshot-cache.ts";
import type { CanvasBridge } from "#lib/wasm/bridge";

const SNAPSHOT_BIN_MIME = "application/vnd.canvas.snapshot+lz4";

export type HydrationOutcome = "hydrated" | "cached" | "deleted" | "skipped";

export interface SnapshotCacheAdapter {
  load: (boardId: string) => Promise<Uint8Array | null>;
  save: (boardId: string, bytes: Uint8Array) => Promise<void>;
  remove: (boardId: string) => Promise<void>;
}

export const DEFAULT_SNAPSHOT_CACHE: SnapshotCacheAdapter = {
  load: loadCachedSnapshot,
  save: saveCachedSnapshot,
  remove: deleteCachedSnapshot,
};

interface BinarySnapshotCanvas {
  receiveSnapshotBin?: (bytes: Uint8Array) => boolean;
  exportSnapshotBin?: () => Uint8Array;
  lastSeenSeq?: () => bigint;
}

function asBinCanvas(bridge: CanvasBridge): BinarySnapshotCanvas {
  return bridge.canvas as unknown as BinarySnapshotCanvas;
}

function isCanv1Payload(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 9 && bytes[0] === 0x43 && bytes[1] === 0x41 && bytes[2] === 0x4e && bytes[3] === 0x56;
}

/** Resolve HTTP `/api/snapshot/{id}` URL respecting host `apiBaseUrl`, owner `?server=` override, or same-origin. */
export function buildSnapshotUrl(boardId: string, isGuest: boolean): string {
  const encoded = encodeURIComponent(boardId);
  if (!isGuest && !getCanvasHostConfig().apiBaseUrl) {
    const search = typeof window !== "undefined" ? window.location.search : "";
    const override = new URLSearchParams(search).get("server");
    if (override) {
      const httpBase = override
        .replace(/\/+$/, "")
        .replace(/^wss:\/\//, "https://")
        .replace(/^ws:\/\//, "http://");
      return `${httpBase}/api/snapshot/${encoded}`;
    }
  }
  return canvasApiUrl(`/api/snapshot/${encoded}`);
}

export interface HydrateSnapshotArgs {
  bridge: CanvasBridge;
  boardId: string;
  isGuest: boolean;
  isDisposed: () => boolean;
  onRemoteUpdate: () => void;
  cache?: SnapshotCacheAdapter | undefined;
  fetchFn?: typeof fetch | undefined;
}

/** Read current `last_seen_seq` from the WASM canvas if supported. */
export function readBridgeLastSeenSeq(bridge: CanvasBridge): bigint {
  try {
    return asBinCanvas(bridge).lastSeenSeq?.() ?? 0n;
  } catch {
    return 0n;
  }
}

/** Export current synced snapshot bytes and persist to IndexedDB cache. */
export async function persistBridgeSnapshot(
  bridge: CanvasBridge,
  boardId: string,
  cache: SnapshotCacheAdapter = DEFAULT_SNAPSHOT_CACHE,
): Promise<bigint> {
  const seq = readBridgeLastSeenSeq(bridge);
  if (seq <= 0n) return 0n;
  try {
    const bytes = asBinCanvas(bridge).exportSnapshotBin?.();
    if (bytes && isCanv1Payload(bytes)) {
      await cache.save(boardId, bytes);
      return seq;
    }
  } catch {
    // Non-fatal cache write failure.
  }
  return 0n;
}

async function applyBinaryBody(
  res: Response,
  args: HydrateSnapshotArgs,
  cache: SnapshotCacheAdapter,
): Promise<HydrationOutcome> {
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (args.isDisposed() || !isCanv1Payload(bytes)) return "skipped";
  if (!asBinCanvas(args.bridge).receiveSnapshotBin?.(bytes)) return "skipped";
  args.onRemoteUpdate();
  void cache.save(args.boardId, bytes).catch(() => undefined);
  return "hydrated";
}

async function handleNotFound(res: Response, boardId: string, cache: SnapshotCacheAdapter): Promise<HydrationOutcome> {
  const ct = res.headers.get("Content-Type")?.toLowerCase() ?? "";
  if (!ct.includes("application/json")) return "skipped";
  await cache.remove(boardId).catch(() => undefined);
  return "deleted";
}

async function applyHttpResponse(
  res: Response,
  args: HydrateSnapshotArgs,
  cache: SnapshotCacheAdapter,
): Promise<HydrationOutcome> {
  if (res.status === 404) return handleNotFound(res, args.boardId, cache);
  if (res.status === 304) return "cached";
  if (!res.ok) return "skipped";
  const ct = res.headers.get("Content-Type") ?? "";
  if (ct.includes("snapshot+lz4") || ct.includes("octet-stream")) {
    return applyBinaryBody(res, args, cache);
  }
  const text = await res.text();
  if (args.isDisposed() || !args.bridge.receiveSyncMsg(text)) return "skipped";
  args.onRemoteUpdate();
  return "hydrated";
}

function resolveFetchFn(args: HydrateSnapshotArgs): typeof fetch | null {
  if (args.fetchFn) return args.fetchFn;
  return typeof window.fetch === "function" ? window.fetch.bind(window) : null;
}

async function hydrateFromLocalCache(args: HydrateSnapshotArgs, cache: SnapshotCacheAdapter): Promise<boolean> {
  let cached: Uint8Array | null;
  try {
    cached = await cache.load(args.boardId);
  } catch {
    return false;
  }
  if (args.isDisposed() || !cached) return false;
  try {
    if (asBinCanvas(args.bridge).receiveSnapshotBin?.(cached)) {
      args.onRemoteUpdate();
      return true;
    }
  } catch {
    // Corrupt cached snapshot payload: evict and fall back to server hydration.
  }
  void cache.remove(args.boardId).catch(() => undefined);
  return false;
}

/** Hydrate board from local IndexedDB cache + conditional HTTP `CANV1` snapshot before WS connect. */
export async function hydrateBoardSnapshot(args: HydrateSnapshotArgs): Promise<HydrationOutcome> {
  const cache = args.cache ?? DEFAULT_SNAPSHOT_CACHE;
  const hadCache = await hydrateFromLocalCache(args, cache);
  if (args.isDisposed()) return "skipped";
  const fetchImpl = resolveFetchFn(args);
  if (!fetchImpl) return hadCache ? "cached" : "skipped";

  const headers: Record<string, string> = { Accept: SNAPSHOT_BIN_MIME };
  const seq = readBridgeLastSeenSeq(args.bridge);
  if (seq > 0n) headers["If-None-Match"] = `"seq-${seq.toString()}"`;
  try {
    const res = await fetchImpl(buildSnapshotUrl(args.boardId, args.isGuest), {
      cache: "no-store",
      headers,
    });
    if (args.isDisposed()) return "skipped";
    return await applyHttpResponse(res, args, cache);
  } catch {
    return hadCache ? "cached" : "skipped";
  }
}
