// Single source of truth for every browser overlay rendered inside the BaseWindow shellView.
// Adding a new overlay kind here requires registering its card width in OVERLAY_META
// and handling it exhaustively in BrowserOverlayLayer.svelte.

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
  | { readonly kind: "extensions"; readonly anchor: OverlayRect }
  | { readonly kind: "site-info"; readonly anchor: OverlayRect; readonly info: BrowserSiteInfo }
  | { readonly kind: "permission"; readonly anchor: OverlayRect; readonly prompt: BrowserPermissionPrompt }
  | { readonly kind: "chrome-import" }
  | { readonly kind: "history" };

export type ActiveBrowserOverlayKind = Exclude<BrowserOverlaySpec["kind"], "none">;

export interface OverlayMeta {
  readonly width: number;
}

/** Exhaustive sizing registry: every BrowserOverlaySpec kind must declare its card width. */
export const OVERLAY_META: Readonly<Record<ActiveBrowserOverlayKind, OverlayMeta>> = {
  "basic-auth": { width: 380 },
  "display-media": { width: 680 },
  downloads: { width: 360 },
  extensions: { width: 320 },
  "site-info": { width: 320 },
  permission: { width: 340 },
  "chrome-import": { width: 720 },
  history: { width: 680 },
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
