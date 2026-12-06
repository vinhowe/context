import { canvasApiUrl } from "#lib/host-config";
import type { CanvasBridge } from "#lib/wasm/bridge";

interface FaviconApiResponse {
  host?: unknown;
  sha256?: unknown;
  mime?: unknown;
}

const resolvedFavicons = new Map<string, { sha256: string; mime: string } | null>();
const inFlightHosts = new Set<string>();

function isSafeHttpUrl(url: string): boolean {
  return url.startsWith("https://") || url.startsWith("http://");
}

/** Open a safe `http(s)` URL in a new tab with `noopener,noreferrer`. */
export function openExternalLink(url: string): void {
  if (!isSafeHttpUrl(url) || typeof window === "undefined") return;
  window.open(url, "_blank", "noopener,noreferrer");
}

/** Hydrate site-direct favicons for all visible Markdown link hosts on the active viewport. */
export function hydrateVisibleLinkFavicons(
  bridge: CanvasBridge,
  viewportW: number,
  viewportH: number,
  onRegistered?: () => void,
): void {
  const hosts = bridge.visibleLinkHosts(viewportW, viewportH);
  if (!Array.isArray(hosts) || hosts.length === 0) return;
  for (const host of hosts) {
    const cached = resolvedFavicons.get(host);
    if (cached !== undefined) {
      if (cached && bridge.registerFavicon(host, cached.sha256, cached.mime)) onRegistered?.();
      continue;
    }
    if (inFlightHosts.has(host)) continue;
    inFlightHosts.add(host);
    void fetchHostFavicon(host).then((entry) => {
      inFlightHosts.delete(host);
      resolvedFavicons.set(host, entry);
      if (entry && bridge.registerFavicon(host, entry.sha256, entry.mime)) onRegistered?.();
    });
  }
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
