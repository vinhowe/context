import { canvasApiUrl } from "#lib/host-config";

interface FaviconBridge {
  visibleLinkHosts(viewportW: number, viewportH: number): string[];
  registerFavicon(host: string, sha256: string, mime: string): boolean;
}

interface FaviconApiResponse {
  host?: unknown;
  sha256?: unknown;
  mime?: unknown;
}

interface ResolvedFavicon {
  sha256: string;
  mime: string;
}

interface PendingBatch {
  entries: Map<string, ResolvedFavicon>;
  timer: ReturnType<typeof setTimeout> | null;
  onRegistered?: (() => void) | undefined;
  isDisposed?: (() => boolean) | undefined;
}

const FAVICON_BATCH_DELAY_MS = 50;
const resolvedFavicons = new Map<string, ResolvedFavicon | null>();
const inFlightHosts = new Set<string>();
const pendingByBridge = new WeakMap<FaviconBridge, PendingBatch>();

function isSafeHttpUrl(url: string): boolean {
  return url.startsWith("https://") || url.startsWith("http://");
}

/** Open a safe `http(s)` URL in a new tab with `noopener,noreferrer`. */
export function openExternalLink(url: string): void {
  if (!isSafeHttpUrl(url) || typeof window === "undefined") return;
  window.open(url, "_blank", "noopener,noreferrer");
}

function flushBridgeFavicons(bridge: FaviconBridge, batch: PendingBatch): void {
  batch.timer = null;
  if (batch.isDisposed?.() || batch.entries.size === 0) {
    batch.entries.clear();
    return;
  }
  let changed = false;
  for (const [host, entry] of batch.entries) {
    if (bridge.registerFavicon(host, entry.sha256, entry.mime)) changed = true;
  }
  batch.entries.clear();
  if (changed) batch.onRegistered?.();
}

function queueBridgeFavicon(
  bridge: FaviconBridge,
  host: string,
  entry: ResolvedFavicon,
  hooks: { onRegistered?: (() => void) | undefined; isDisposed?: (() => boolean) | undefined },
): void {
  if (hooks.isDisposed?.()) return;
  let batch = pendingByBridge.get(bridge);
  if (!batch) {
    batch = { entries: new Map(), timer: null };
    pendingByBridge.set(bridge, batch);
  }
  batch.entries.set(host, entry);
  batch.onRegistered = hooks.onRegistered;
  batch.isDisposed = hooks.isDisposed;
  batch.timer ??= setTimeout(() => flushBridgeFavicons(bridge, batch), FAVICON_BATCH_DELAY_MS);
}

function requestHostFavicon(
  bridge: FaviconBridge,
  host: string,
  hooks: { onRegistered?: (() => void) | undefined; isDisposed?: (() => boolean) | undefined },
): void {
  if (inFlightHosts.has(host)) return;
  inFlightHosts.add(host);
  void fetchHostFavicon(host).then((entry) => {
    inFlightHosts.delete(host);
    resolvedFavicons.set(host, entry);
    if (entry) queueBridgeFavicon(bridge, host, entry, hooks);
  });
}

interface FaviconHooks {
  onRegistered?: (() => void) | undefined;
  isDisposed?: (() => boolean) | undefined;
}

function hydrateOneHost(bridge: FaviconBridge, host: string, hooks: FaviconHooks): boolean {
  const cached = resolvedFavicons.get(host);
  if (cached === undefined) {
    requestHostFavicon(bridge, host, hooks);
    return false;
  }
  return Boolean(cached && bridge.registerFavicon(host, cached.sha256, cached.mime));
}

/** Hydrate site-direct favicons for visible Markdown link hosts, batching registrations per frame window. */
export function hydrateVisibleLinkFavicons(
  bridge: FaviconBridge,
  viewportW: number,
  viewportH: number,
  hooks?: FaviconHooks,
): void {
  const safeHooks: FaviconHooks = hooks ?? {};
  if (safeHooks.isDisposed?.()) return;
  const hosts = bridge.visibleLinkHosts(viewportW, viewportH);
  if (!Array.isArray(hosts) || hosts.length === 0) return;
  let registeredAny = false;
  for (const host of hosts) {
    if (hydrateOneHost(bridge, host, safeHooks)) registeredAny = true;
  }
  if (registeredAny) safeHooks.onRegistered?.();
}

async function fetchHostFavicon(host: string): Promise<{ sha256: string; mime: string } | null> {
  try {
    const res = await fetch(canvasApiUrl(`/api/favicon?host=${encodeURIComponent(host)}`));
    if (!res.ok) return null;
    const body = (await res.json()) as FaviconApiResponse;
    if (typeof body.sha256 === "string" && typeof body.mime === "string" && body.sha256.length === 64) {
      return { sha256: body.sha256, mime: body.mime };
    }
    return null;
  } catch {
    return null;
  }
}
