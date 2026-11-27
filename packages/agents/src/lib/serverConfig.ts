/**
 * Persisted server target for embedded mode (for example `app://sidebar` inside Electron, where
 * `window.location.origin` is not a T3 server).
 */
import { desktopBridge } from "./desktop";

const STORAGE_KEY = "context.agents.server";
export const DEFAULT_EMBEDDED_SERVER_URL = "https://neutron.tailnet.ts.net:5834";
export const SERVER_CONFIG_EVENT = "context:agents-server-changed";

export interface AgentServerConfig {
  readonly url: string;
  readonly token?: string;
}

/** True when running without T3's desktopBridge under a non-HTTP scheme (`app:` or `file:`). */
export function isCustomServerMode(): boolean {
  if (desktopBridge || typeof window === "undefined") return false;
  return window.location.protocol === "app:" || window.location.protocol === "file:";
}

function normalizeServerUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin}${path}`;
  } catch {
    return null;
  }
}

function parseStoredConfig(parsed: unknown): AgentServerConfig | null {
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const url = typeof record.url === "string" ? normalizeServerUrl(record.url) : null;
  if (!url) return null;
  const rawToken = typeof record.token === "string" ? record.token.trim() : "";
  return rawToken ? { url, token: rawToken } : { url };
}

function readStoredConfig(): AgentServerConfig | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? parseStoredConfig(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** Active custom server config, falling back to the default embedded server under `app:`/`file:`. */
export function getServerConfig(): AgentServerConfig | null {
  return readStoredConfig() ?? (isCustomServerMode() ? { url: DEFAULT_EMBEDDED_SERVER_URL } : null);
}

function notifyChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SERVER_CONFIG_EVENT));
}

/** Persist a custom T3 server URL (and optional bearer token) and trigger reconnection. */
export function setServerConfig(
  config: { readonly url: string; readonly token?: string } | null,
): AgentServerConfig | null {
  if (config === null) {
    if (typeof localStorage !== "undefined") localStorage.removeItem(STORAGE_KEY);
    notifyChanged();
    return null;
  }
  const url = normalizeServerUrl(config.url);
  if (!url) throw new Error("Enter a valid http:// or https:// server URL.");
  const token = config.token?.trim();
  const saved: AgentServerConfig = token !== undefined && token.length > 0 ? { url, token } : { url };
  if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  notifyChanged();
  return saved;
}

/**
 * Trades a T3 server pairing token for a session cookie at `${url}/api/auth/browser-session`,
 * saves the server URL, and triggers reconnection.
 */
export async function pairServer(url: string, pairingToken: string): Promise<AgentServerConfig> {
  const normalized = normalizeServerUrl(url);
  if (!normalized) throw new Error("Enter a valid http:// or https:// server URL.");
  const credential = pairingToken.trim();
  if (!credential) throw new Error("Enter a pairing token.");
  const response = await fetch(`${normalized}/api/auth/browser-session`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ credential }),
  });
  if (!response.ok) {
    throw new Error(`Pairing failed (${response.status}): ${await response.text()}`);
  }
  const saved = setServerConfig({ url: normalized });
  return saved ?? { url: normalized };
}
