// Typed IPC contract between Context's opaque Layer 0 shellView (#context), the main process
// ContextWindow coordinator, and the pre-warmed transparent Layer 2 overlayView (#overlay).
import type { QuickSwitcherOverlayEvent, QuickSwitcherOverlaySnapshot } from "@context/agents";
import type { OverlayRect } from "./browser-overlay";

export interface OverlayShadowInset {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

const OVERLAY_SHADOW_INSET: OverlayShadowInset = {
  left: 24,
  right: 24,
  top: 12,
  bottom: 32,
};

/** Omnibox sits directly below the address input; cap top gutter to the 4px gap so clicks on the input are never intercepted. */
export const OMNIBOX_SHADOW_INSET: OverlayShadowInset = {
  left: 24,
  right: 24,
  top: 4,
  bottom: 32,
};

/** Flush zero-inset bounds for shadowless overlays (e.g. stage drop preview ghosts). */
export const ZERO_OVERLAY_INSET: OverlayShadowInset = {
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
};

declare const OVERLAY_RECT_BRAND: unique symbol;

/** Branded Layer 2 rect bounds; construct via `computePaddedOverlayRect(...)` so shadow gutters are never forgotten. */
export interface ContextOverlayRectBounds {
  readonly kind: "rect";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly [OVERLAY_RECT_BRAND]: true;
}

/** Expand a popover card's window rect by transparent shadow gutter so Layer 2 OS bounds never clip FloatingSurface shadows. */
export function computePaddedOverlayRect(
  card: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  inset: OverlayShadowInset = OVERLAY_SHADOW_INSET,
): { readonly bounds: ContextOverlayRectBounds; readonly padLeft: number; readonly padTop: number } {
  const cardX = Math.max(0, Math.round(card.x));
  const cardY = Math.max(0, Math.round(card.y));
  const cardW = Math.max(1, Math.round(card.width));
  const cardH = Math.max(1, Math.round(card.height));
  const padLeft = Math.min(inset.left, cardX);
  const padTop = Math.min(inset.top, cardY);
  const bounds = {
    kind: "rect" as const,
    x: cardX - padLeft,
    y: cardY - padTop,
    width: cardW + padLeft + inset.right,
    height: cardH + padTop + inset.bottom,
  } as ContextOverlayRectBounds;
  return {
    bounds,
    padLeft,
    padTop,
  };
}

export type ContextOverlayBounds = { readonly kind: "full" } | ContextOverlayRectBounds;

/**
 * Placement invariant for visible Layer 2 overlays:
 * - `focus: true` (modal overlays like MRU or QuickSwitcher) may claim the full window or a rect.
 * - `focus: false` (non-focusing overlays like omnibox, session menu, or drag ghosts) must supply
 *   an explicit `rect` so Layer 2 can never blanket Layer 0's sidebar or pointer targets.
 */
export type ContextOverlayPlacement =
  | { readonly focus: true; readonly bounds: ContextOverlayBounds }
  | { readonly focus: false; readonly bounds: ContextOverlayRectBounds };

export interface MruTaskOverlayRow {
  readonly id: string;
  readonly displayName: string;
  readonly color: string;
  readonly isCurrent: boolean;
  readonly isPrivate: boolean;
  readonly hiddenPrivate: boolean;
  readonly tabPreviewText: string;
  readonly tabCount: number;
  readonly firstNoteTitle: string | null;
  readonly agentCount: number;
  readonly canvasCount: number;
  readonly terminalCount: number;
}

export interface MruWorkspaceOverlayRow {
  readonly key: string;
  readonly kind: "tab" | "closed-tab" | "agent" | "canvas" | "outliner" | "terminal";
  readonly title: string;
  readonly subtitle: string;
  readonly favicon?: string;
  readonly isCurrent: boolean;
  readonly isClosed: boolean;
}

export interface OmniboxOverlayItem {
  readonly id: string;
  readonly kind: "search" | "go" | "tab" | "history";
  readonly title: string;
  readonly displayUrl: string;
  readonly query?: string;
  readonly pinned?: boolean;
}

interface StageDropOverlayState {
  readonly label: string;
  readonly zone: "left" | "right" | "top" | "bottom" | "center";
}

export type ContextOverlaySurface =
  | { readonly kind: "none" }
  | { readonly kind: "mru-tasks"; readonly selectedIndex: number; readonly tasks: readonly MruTaskOverlayRow[] }
  | {
      readonly kind: "mru-workspace";
      readonly taskName: string | null;
      readonly taskColor: string | null;
      readonly selectedIndex: number;
      readonly items: readonly MruWorkspaceOverlayRow[];
    }
  | { readonly kind: "quick-switcher"; readonly snapshot: QuickSwitcherOverlaySnapshot }
  | {
      readonly kind: "omnibox";
      readonly anchor: OverlayRect;
      readonly typedPrefix: string;
      readonly selectedIndex: number;
      readonly items: readonly OmniboxOverlayItem[];
    }
  | {
      readonly kind: "session-menu";
      readonly anchor: OverlayRect;
      readonly taskName: string;
      readonly scoped: boolean;
      readonly cleared: boolean;
    }
  | {
      readonly kind: "find";
      readonly query: string;
      readonly activeMatchOrdinal: number;
      readonly matches: number;
      readonly focusSeq: number;
      readonly padLeft: number;
      readonly padTop: number;
      readonly width: number;
    }
  | { readonly kind: "stage-drop"; readonly state: StageDropOverlayState };

export type ContextOverlayActiveSurface = Exclude<ContextOverlaySurface, { readonly kind: "none" }>;

export type ContextOverlayUpdate =
  | (ContextOverlayPlacement & {
      readonly seq: number;
      readonly surface: ContextOverlayActiveSurface;
    })
  | {
      readonly seq: number;
      readonly focus: false;
      readonly bounds: ContextOverlayBounds;
      readonly surface: { readonly kind: "none" };
    };

export interface ContextOverlayPresented {
  readonly seq: number;
  readonly visible: boolean;
  readonly bounds?: ContextOverlayBounds;
}

export type ContextOverlayEvent =
  | { readonly target: "mru-tasks"; readonly type: "commit"; readonly index?: number }
  | { readonly target: "mru-tasks"; readonly type: "step"; readonly delta: -1 | 1 }
  | { readonly target: "mru-tasks"; readonly type: "cancel" }
  | { readonly target: "mru-workspace"; readonly type: "commit"; readonly index?: number; readonly split?: boolean }
  | { readonly target: "mru-workspace"; readonly type: "step"; readonly delta: -1 | 1 }
  | { readonly target: "mru-workspace"; readonly type: "cancel" }
  | { readonly target: "quick-switcher"; readonly event: QuickSwitcherOverlayEvent }
  | { readonly target: "omnibox"; readonly type: "hover"; readonly index: number }
  | { readonly target: "omnibox"; readonly type: "pick"; readonly index: number; readonly newTab: boolean }
  | { readonly target: "session-menu"; readonly type: "toggle" }
  | { readonly target: "session-menu"; readonly type: "clear-data" }
  | { readonly target: "session-menu"; readonly type: "close" }
  | { readonly target: "find"; readonly type: "query"; readonly text: string }
  | { readonly target: "find"; readonly type: "step"; readonly forward: boolean }
  | { readonly target: "find"; readonly type: "close" }
  | { readonly target: "find"; readonly type: "blur" }
  | { readonly target: "browser-overlay"; readonly type: "open-extensions" };
