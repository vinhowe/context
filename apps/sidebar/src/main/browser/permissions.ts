import { join } from "node:path";
import { systemPreferences, type Session } from "electron";
import type {
  BrowserPermissionDecision,
  BrowserPermissionEntry,
  BrowserPermissionKind,
  BrowserPermissionPrompt,
  BrowserSiteInfo,
} from "../../shared/browser-overlay.js";
import { DebouncedJsonStore } from "../files.js";

const FILE_NAME = "browser-permissions.json";

const MANAGED_PERMISSIONS = new Set<BrowserPermissionKind>([
  "media",
  "display-capture",
  "notifications",
  "clipboard-read",
  "clipboard-sanitized-write",
  "window-management",
]);

/**
 * Non-sensitive and challenge-critical Chromium permissions allowed by default (matching standard
 * Chrome behavior). Includes `storage-access` / `top-level-storage-access` for cross-origin
 * verification iframes (e.g. Cloudflare Turnstile) and `unknown` for unmapped internal Chromium
 * permissions such as Private State Tokens / Privacy Pass, while all hardware, location, network,
 * and sensitive user-data permissions remain explicitly gated.
 */
const AUTO_ALLOW_PERMISSIONS = new Set([
  "fullscreen",
  "pointerLock",
  "storage-access",
  "top-level-storage-access",
  "persistent-storage",
  "mediaKeySystem",
  "screen-wake-lock",
  "background-sync",
  "sensors",
  "unknown",
]);

function isManagedPermission(permission: string): permission is BrowserPermissionKind {
  return MANAGED_PERMISSIONS.has(permission as BrowserPermissionKind);
}

export function originOfUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "chrome-extension:") {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

export function permissionDetail(permission: BrowserPermissionKind, mediaTypes?: readonly string[]): string {
  if (permission === "media") {
    const hasCam = mediaTypes?.includes("video");
    const hasMic = mediaTypes?.includes("audio");
    if (hasCam && hasMic) return "Use your camera and microphone";
    if (hasMic) return "Use your microphone";
    return "Use your camera";
  }
  const labels: Readonly<Record<Exclude<BrowserPermissionKind, "media">, string>> = {
    "display-capture": "Share your screen, window, or tab",
    notifications: "Show desktop notifications",
    "clipboard-read": "Read text and images from your clipboard",
    "clipboard-sanitized-write": "Copy content to your clipboard",
    "window-management": "Manage windows across displays",
  };
  return labels[permission];
}

async function askMacMediaAccess(mediaTypes: readonly string[]): Promise<boolean> {
  if (process.platform !== "darwin") return true;
  const asks: Promise<boolean>[] = [];
  if (mediaTypes.includes("video")) asks.push(systemPreferences.askForMediaAccess("camera"));
  if (mediaTypes.includes("audio")) asks.push(systemPreferences.askForMediaAccess("microphone"));
  if (asks.length === 0) asks.push(systemPreferences.askForMediaAccess("camera"));
  const results = await Promise.all(asks);
  return results.every(Boolean);
}

type PromptFn = (
  prompt: Omit<BrowserPermissionPrompt, "requestId">,
) => Promise<{ decision: BrowserPermissionDecision; remember: boolean }>;

type PermissionGrants = Map<string, Map<BrowserPermissionKind, BrowserPermissionDecision>>;

function parseGrants(raw: unknown): PermissionGrants {
  const grants: PermissionGrants = new Map();
  if (typeof raw !== "object" || raw === null) return grants;
  for (const [origin, perms] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof perms !== "object" || perms === null) continue;
    const map = new Map<BrowserPermissionKind, BrowserPermissionDecision>();
    for (const [k, v] of Object.entries(perms as Record<string, unknown>)) {
      if (isManagedPermission(k) && (v === "allow" || v === "block")) map.set(k, v);
    }
    if (map.size > 0) grants.set(origin, map);
  }
  return grants;
}

/** Persisted per-origin permission store plus in-session self-signed certificate overrides. */
export class BrowserPermissionStore {
  private readonly grants: PermissionGrants;
  private readonly certOverrides = new Set<string>();
  private readonly store: DebouncedJsonStore<PermissionGrants>;

  constructor(userDataDir: string) {
    this.store = new DebouncedJsonStore<PermissionGrants>(join(userDataDir, FILE_NAME), {
      fallback: new Map(),
      parse: parseGrants,
      serialize: () => {
        const out: Record<string, Record<string, BrowserPermissionDecision>> = {};
        for (const [origin, map] of this.grants) out[origin] = Object.fromEntries(map.entries());
        return out;
      },
      pretty: true,
    });
    this.grants = this.store.load();
  }

  getDecision(origin: string, permission: BrowserPermissionKind): BrowserPermissionDecision | null {
    return this.grants.get(origin)?.get(permission) ?? null;
  }

  setDecision(origin: string, permission: BrowserPermissionKind, decision: BrowserPermissionDecision | "reset"): void {
    const map = this.grants.get(origin) ?? new Map<BrowserPermissionKind, BrowserPermissionDecision>();
    if (decision === "reset") {
      map.delete(permission);
      if (map.size === 0) this.grants.delete(origin);
    } else {
      map.set(permission, decision);
      this.grants.set(origin, map);
    }
    this.store.schedule();
  }

  listForOrigin(origin: string): BrowserPermissionEntry[] {
    const map = this.grants.get(origin);
    if (!map) return [];
    return [...map.entries()].map(([permission, decision]) => ({ permission, decision }));
  }

  allowCertHost(host: string): void {
    this.certOverrides.add(host);
  }

  hasCertOverride(host: string): boolean {
    return this.certOverrides.has(host);
  }

  revokeCertHost(host: string): void {
    this.certOverrides.delete(host);
  }

  securityFor(rawUrl: string): BrowserSiteInfo["security"] {
    try {
      const u = new URL(rawUrl);
      if (u.protocol === "chrome-extension:" || u.protocol === "about:" || u.protocol === "data:") return "internal";
      if (this.certOverrides.has(u.host)) return "cert-override";
      if (u.protocol === "https:") return "secure";
      return "insecure";
    } catch {
      return "internal";
    }
  }

  siteInfoFor(rawUrl: string): BrowserSiteInfo {
    let origin = "";
    let host: string;
    try {
      const u = new URL(rawUrl);
      origin = originOfUrl(rawUrl) ?? u.origin;
      host = u.host || rawUrl;
    } catch {
      host = rawUrl;
    }
    return {
      url: rawUrl,
      origin,
      host,
      security: this.securityFor(rawUrl),
      permissions: origin ? this.listForOrigin(origin) : [],
    };
  }

  installOn(browserSession: Session, promptUser: PromptFn): void {
    browserSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
      if (AUTO_ALLOW_PERMISSIONS.has(permission)) return true;
      if (!isManagedPermission(permission)) return false;
      if (permission === "display-capture") return true;
      const origin = originOfUrl(requestingOrigin);
      if (!origin) return false;
      return this.getDecision(origin, permission) === "allow";
    });

    browserSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      if (AUTO_ALLOW_PERMISSIONS.has(permission)) {
        callback(true);
        return;
      }
      if (!isManagedPermission(permission)) {
        callback(false);
        return;
      }
      const rawOrigin = details.requestingUrl || wc.getURL();
      const origin = originOfUrl(rawOrigin);
      if (!origin) {
        callback(false);
        return;
      }
      const mediaTypes =
        permission === "media" && "mediaTypes" in details && Array.isArray(details.mediaTypes)
          ? (details.mediaTypes as string[])
          : undefined;
      void this.handleRequest(origin, permission, mediaTypes, promptUser).then(callback);
    });
  }

  private async handleRequest(
    origin: string,
    permission: BrowserPermissionKind,
    mediaTypes: readonly string[] | undefined,
    promptUser: PromptFn,
  ): Promise<boolean> {
    // Display capture always opens the Chrome-style 3-tab picker, which itself is the user consent UI.
    if (permission === "display-capture") return true;
    const saved = this.getDecision(origin, permission);
    if (saved === "block") return false;
    if (saved === "allow") {
      return permission === "media" ? askMacMediaAccess(mediaTypes ?? ["video"]) : true;
    }
    const { decision, remember } = await promptUser({
      origin,
      permission,
      detail: permissionDetail(permission, mediaTypes),
    });
    if (remember) this.setDecision(origin, permission, decision);
    if (decision !== "allow") return false;
    return permission === "media" ? askMacMediaAccess(mediaTypes ?? ["video"]) : true;
  }
}
