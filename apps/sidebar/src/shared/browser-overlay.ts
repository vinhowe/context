// Single source of truth for every browser overlay rendered in the top transparent WebContentsView.
// Adding a new overlay kind here requires registering its presentation metadata in OVERLAY_META
// and handling it exhaustively in BrowserOverlayApp.svelte.

export interface OverlayRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type BrowserPermissionKind =
  "media" | "display-capture" | "notifications" | "clipboard-read" | "clipboard-sanitized-write" | "window-management";

export type BrowserPermissionDecision = "allow" | "block";

export interface BrowserPermissionEntry {
  readonly permission: BrowserPermissionKind;
  readonly decision: BrowserPermissionDecision;
}

export interface BrowserPermissionPrompt {
  readonly requestId: string;
  readonly origin: string;
  readonly permission: BrowserPermissionKind;
  readonly detail: string;
}

export interface BrowserSiteInfo {
  readonly url: string;
  readonly origin: string;
  readonly host: string;
  readonly security: "secure" | "insecure" | "cert-override" | "internal";
  readonly permissions: readonly BrowserPermissionEntry[];
}

export interface DisplayMediaItem {
  readonly kind: "tab" | "window" | "screen";
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly thumb: string;
}

export interface DisplayMediaPick {
  readonly kind: "tab" | "window" | "screen";
  readonly id: string;
  readonly audio: boolean;
}

export type BrowserOverlaySpec =
  | { readonly kind: "none" }
  | { readonly kind: "basic-auth"; readonly requestId: string; readonly host: string; readonly realm: string }
  | {
      readonly kind: "display-media";
      readonly requestId: string;
      readonly items: readonly DisplayMediaItem[];
      readonly desktopError: string;
    }
  | { readonly kind: "downloads"; readonly anchor: OverlayRect }
  | { readonly kind: "site-info"; readonly anchor: OverlayRect; readonly info: BrowserSiteInfo }
  | { readonly kind: "permission"; readonly anchor: OverlayRect; readonly prompt: BrowserPermissionPrompt };

export type ActiveBrowserOverlayKind = Exclude<BrowserOverlaySpec["kind"], "none">;

type OverlayPresentationMode = "modal" | "anchored-modal" | "anchored-floating";

export interface OverlayMeta {
  readonly mode: OverlayPresentationMode;
  readonly width: number;
  readonly height: number;
}

/** Exhaustive presentation registry: every BrowserOverlaySpec kind must declare its layering mode. */
export const OVERLAY_META: Readonly<Record<ActiveBrowserOverlayKind, OverlayMeta>> = {
  "basic-auth": { mode: "modal", width: 380, height: 260 },
  "display-media": { mode: "modal", width: 680, height: 520 },
  downloads: { mode: "anchored-modal", width: 360, height: 340 },
  "site-info": { mode: "anchored-modal", width: 320, height: 320 },
  permission: { mode: "anchored-floating", width: 340, height: 148 },
};

export type BrowserOverlayAction =
  | { readonly type: "dismiss" }
  | { readonly type: "basic-auth"; readonly requestId: string; readonly username: string; readonly password: string }
  | { readonly type: "basic-auth-cancel"; readonly requestId: string }
  | { readonly type: "display-media"; readonly requestId: string; readonly pick: DisplayMediaPick | null }
  | {
      readonly type: "permission-decide";
      readonly requestId: string;
      readonly decision: BrowserPermissionDecision;
      readonly remember: boolean;
    }
  | {
      readonly type: "permission-set";
      readonly origin: string;
      readonly permission: BrowserPermissionKind;
      readonly decision: BrowserPermissionDecision | "reset";
    }
  | { readonly type: "cert-revoke"; readonly host: string }
  | {
      readonly type: "download-action";
      readonly id: string;
      readonly action: "pause" | "resume" | "cancel" | "open" | "reveal";
    }
  | { readonly type: "clear-downloads" };

const EDGE_MARGIN = 12;
const ANCHOR_GAP = 6;

/** Compute the WebContentsView bounds for an overlay within the host window's content bounds. */
export function computeOverlayBounds(
  spec: BrowserOverlaySpec,
  host: { readonly width: number; readonly height: number },
): OverlayRect | null {
  if (spec.kind === "none") return null;
  const meta = OVERLAY_META[spec.kind];
  if (meta.mode === "modal" || meta.mode === "anchored-modal") {
    return { x: 0, y: 0, width: Math.max(0, Math.round(host.width)), height: Math.max(0, Math.round(host.height)) };
  }
  const width = Math.min(meta.width, Math.max(200, host.width - EDGE_MARGIN * 2));
  const height = Math.min(meta.height, Math.max(100, host.height - EDGE_MARGIN * 2));
  const anchor = "anchor" in spec ? spec.anchor : { x: EDGE_MARGIN, y: 40, width: 0, height: 0 };
  const x = Math.max(EDGE_MARGIN, Math.min(anchor.x, host.width - width - EDGE_MARGIN));
  const y = Math.max(EDGE_MARGIN, Math.min(anchor.y + anchor.height + ANCHOR_GAP, host.height - height - EDGE_MARGIN));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** Clamp an anchored popover card inside full-window modal coordinates. */
export function clampPopoverPosition(
  anchor: OverlayRect,
  cardWidth: number,
  viewport: { readonly width: number; readonly height: number },
): { readonly left: number; readonly top: number } {
  const alignRight = anchor.x + cardWidth > viewport.width - EDGE_MARGIN;
  const rawLeft = alignRight ? anchor.x + anchor.width - cardWidth : anchor.x;
  const left = Math.max(EDGE_MARGIN, Math.min(rawLeft, viewport.width - cardWidth - EDGE_MARGIN));
  const top = Math.max(EDGE_MARGIN, Math.min(anchor.y + anchor.height + ANCHOR_GAP, viewport.height - 160));
  return { left: Math.round(left), top: Math.round(top) };
}

export function assertNeverOverlay(value: never): never {
  throw new Error(`Unhandled browser overlay: ${JSON.stringify(value)}`);
}
