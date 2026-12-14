import type { WasmCanvas } from "$canvas-wasm";
import { canvasCall } from "./wasm/client-delegates.ts";

export type CommentFilterMode = "open" | "resolved" | "all";

type CommentAnchorView =
  { kind: "world"; x: number; y: number } | { kind: "node"; node_id: string; u: number; v: number };

type CommentAnchorPreview = CommentAnchorView & {
  world_x: number;
  world_y: number;
  screen_x: number;
  screen_y: number;
};

interface CommentReactionView {
  emoji: string;
  count: number;
  reacted_by_me: boolean;
}

interface CommentMessageView {
  id: string;
  author_id: string;
  author_name: string;
  author_hue: number;
  body: string;
  created_at_ms: number;
  edited_at_ms: number | null;
  is_mine: boolean;
  reactions: CommentReactionView[];
}

export interface CommentThreadView {
  node_id: string;
  anchor: CommentAnchorView;
  world_x: number;
  world_y: number;
  screen_x: number;
  screen_y: number;
  resolved: boolean;
  resolved_by: string | null;
  resolved_at_ms: number | null;
  created_at_ms: number;
  updated_at_ms: number;
  reply_count: number;
  messages: CommentMessageView[];
}

export interface CommentPinCluster {
  id: string;
  thread_ids: string[];
  count: number;
  screen_x: number;
  screen_y: number;
  world_x: number;
  world_y: number;
  author_name: string;
  author_hue: number;
  preview: string;
  created_at_ms: number;
  reply_count: number;
  resolved: boolean;
  anchor_node_id: string | null;
}

export interface CommentOverlayView {
  comments_visible: boolean;
  open_count: number;
  resolved_count: number;
  clusters: CommentPinCluster[];
}

export interface DraftCommentPin {
  id: number;
  worldX: number;
  worldY: number;
  screenX: number;
  screenY: number;
  anchoredNodeId: string | null;
  anchorU?: number | undefined;
  anchorV?: number | undefined;
}

export const EMPTY_COMMENT_OVERLAY: CommentOverlayView = {
  comments_visible: true,
  open_count: 0,
  resolved_count: 0,
  clusters: [],
};

export const QUICK_REACTION_EMOJIS = ["👍", "❤️", "🎉", "👀", "🔥", "✅"] as const;

const POPOVER_MARGIN = 12;
const POPOVER_PIN_RIGHT_GAP = 62;
const POPOVER_PIN_LEFT_GAP = 14;
const TOP_SAFE_CLEARANCE = 64;

/** Derive 1-2 uppercase alphanumeric initials for a comment author avatar. */
export function authorInitials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/^[^\p{L}\p{N}]+/u, ""))
    .filter(Boolean);
  const firstWord = words[0];
  const first = firstWord?.[0];
  if (!first) return "?";
  const second = words.length > 1 ? words[words.length - 1]?.[0] : firstWord[1];
  return (first + (second ?? "")).toUpperCase();
}

/** Deterministic accessible OKLCH background color for a comment pin or author avatar. */
export function authorHueColor(hue: number): string {
  const safeHue = Number.isFinite(hue) ? ((Math.round(hue) % 360) + 360) % 360 : 210;
  return `oklch(0.55 0.145 ${safeHue})`;
}

/** Compact, plain-word relative timestamp (no centered dots or em dashes). */
export function formatRelativeTime(timestampMs: number, nowMs = Date.now(), justNowLabel = "Just now"): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return justNowLabel;
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 45) return justNowLabel;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d`;
  return new Date(timestampMs).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Filter and search comment threads by status and free-text query across author names and message bodies. */
export function filterCommentThreads(
  threads: readonly CommentThreadView[],
  filter: CommentFilterMode,
  query: string,
): CommentThreadView[] {
  const needle = query.trim().toLowerCase();
  return threads.filter((thread) => {
    if (filter === "open" && thread.resolved) return false;
    if (filter === "resolved" && !thread.resolved) return false;
    if (!needle) return true;
    return thread.messages.some(
      (msg) => msg.body.toLowerCase().includes(needle) || msg.author_name.toLowerCase().includes(needle),
    );
  });
}

/** Compute viewport-clamped floating popover coordinates anchored cleanly beside a comment pin. */
export function computeCommentPopoverPosition(
  anchor: { x: number; y: number },
  viewport: { width: number; height: number },
  size: { width: number; height: number },
): { left: number; top: number; side: "right" | "left" } {
  const vw = Math.max(320, viewport.width);
  const vh = Math.max(240, viewport.height);
  const w = Math.min(size.width, vw - POPOVER_MARGIN * 2);
  const h = Math.min(size.height, vh - TOP_SAFE_CLEARANCE - POPOVER_MARGIN);

  const rightX = anchor.x + POPOVER_PIN_RIGHT_GAP;
  const leftX = anchor.x - POPOVER_PIN_LEFT_GAP - w;
  const fitsRight = rightX + w <= vw - POPOVER_MARGIN;
  const fitsLeft = leftX >= POPOVER_MARGIN;
  const side: "right" | "left" = fitsRight || !fitsLeft ? "right" : "left";
  const rawLeft = side === "right" ? rightX : leftX;
  const left = Math.max(POPOVER_MARGIN, Math.min(vw - w - POPOVER_MARGIN, rawLeft));

  const rawTop = anchor.y - 36;
  const maxTop = Math.max(TOP_SAFE_CLEARANCE, vh - h - POPOVER_MARGIN);
  const top = Math.max(TOP_SAFE_CLEARANCE, Math.min(maxTop, rawTop));
  return { left, top, side };
}

let cachedCommentCursor: string | null = null;

/** Crisp FigJam-style teardrop pin SVG cursor for active Comment mode (`C`). */
export function buildCommentCursorCss(): string {
  if (cachedCommentCursor) return cachedCommentCursor;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28">` +
    `<path d="M4 24 L4 14 A10 10 0 1 1 14 24 Z" fill="#18181b" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>` +
    `<circle cx="14" cy="14" r="2.2" fill="#ffffff"/>` +
    `</svg>`;
  cachedCommentCursor = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 4 24, crosshair`;
  return cachedCommentCursor;
}

/** Svelte action preventing pointer/wheel gestures inside floating comment panels from reaching the canvas. */
export function stopCanvasBubble(node: HTMLElement): { destroy: () => void } {
  const stop = (e: Event): void => e.stopPropagation();
  node.addEventListener("pointerdown", stop);
  node.addEventListener("wheel", stop, { passive: true });
  return {
    destroy() {
      node.removeEventListener("pointerdown", stop);
      node.removeEventListener("wheel", stop);
    },
  };
}

/** Read screen-projected visible comment pins & clusters, zero-cost when board has no comments. */
export function readVisibleCommentsOverlay(
  canvas: WasmCanvas,
  viewport: { width: number; height: number },
  showResolved: boolean,
  activeNodeId: string | null,
): CommentOverlayView {
  if (typeof canvas.frameOverlayFlags === "function" && (canvas.frameOverlayFlags() & 8) === 0) {
    return EMPTY_COMMENT_OVERLAY;
  }
  return canvasCall<CommentOverlayView>(
    canvas,
    "visible_comments",
    {
      viewport_w: viewport.width,
      viewport_h: viewport.height,
      show_resolved: showResolved,
      active_node_id: activeNodeId,
    },
    EMPTY_COMMENT_OVERLAY,
  );
}

/** Typed comment RPC actions bound to a live `WasmCanvas` accessor and post-mutation sync callback. */
export function createCommentActions(
  getCanvas: () => WasmCanvas | null,
  getViewport: () => { width: number; height: number },
  onMutated: () => void,
) {
  const withCanvas = <T>(fn: (c: WasmCanvas) => T, fallback: T): T => {
    const c = getCanvas();
    return c ? fn(c) : fallback;
  };
  return {
    previewAnchor: (screenX: number, screenY: number): CommentAnchorPreview | null =>
      withCanvas(
        (c) =>
          canvasCall<CommentAnchorPreview | null>(
            c,
            "preview_comment_anchor",
            { screen_x: screenX, screen_y: screenY },
            null,
          ),
        null,
      ),
    projectAnchor: (draft: DraftCommentPin): CommentAnchorPreview | null =>
      withCanvas(
        (c) =>
          canvasCall<CommentAnchorPreview | null>(
            c,
            "project_comment_anchor",
            {
              world_x: draft.worldX,
              world_y: draft.worldY,
              ...(draft.anchoredNodeId !== null && draft.anchorU !== undefined && draft.anchorV !== undefined
                ? { node_id: draft.anchoredNodeId, u: draft.anchorU, v: draft.anchorV }
                : {}),
            },
            null,
          ),
        null,
      ),
    readThread: (nodeId: string): CommentThreadView | null =>
      withCanvas((c) => canvasCall<CommentThreadView | null>(c, "comment_thread", { node_id: nodeId }, null), null),
    listThreads: (filter: CommentFilterMode = "all"): CommentThreadView[] =>
      withCanvas((c) => canvasCall<CommentThreadView[]>(c, "list_comments", { filter }, []), []),
    createAtWorld: (worldX: number, worldY: number, body: string): string | null =>
      withCanvas((c) => {
        const id = canvasCall<string | null>(
          c,
          "create_comment_at",
          { world_x: worldX, world_y: worldY, body, now_ms: Date.now() },
          null,
        );
        if (id) onMutated();
        return id;
      }, null),
    reply: (nodeId: string, body: string): string | null =>
      withCanvas((c) => {
        const id = canvasCall<string | null>(c, "reply_comment", { node_id: nodeId, body, now_ms: Date.now() }, null);
        if (id) onMutated();
        return id;
      }, null),
    editMessage: (nodeId: string, messageId: string, body: string): boolean =>
      withCanvas((c) => {
        const ok = canvasCall<boolean>(
          c,
          "edit_comment_message",
          { node_id: nodeId, message_id: messageId, body, now_ms: Date.now() },
          false,
        );
        if (ok) onMutated();
        return ok;
      }, false),
    deleteMessage: (nodeId: string, messageId: string): boolean =>
      withCanvas((c) => {
        const ok = canvasCall<boolean>(c, "delete_comment_message", { node_id: nodeId, message_id: messageId }, false);
        if (ok) onMutated();
        return ok;
      }, false),
    deleteThread: (nodeId: string): boolean =>
      withCanvas((c) => {
        const ok = canvasCall<boolean>(c, "delete_comment_thread", { node_id: nodeId }, false);
        if (ok) onMutated();
        return ok;
      }, false),
    toggleReaction: (nodeId: string, messageId: string, emoji: string): boolean =>
      withCanvas((c) => {
        const ok = canvasCall<boolean>(
          c,
          "toggle_comment_reaction",
          { node_id: nodeId, message_id: messageId, emoji },
          false,
        );
        if (ok) onMutated();
        return ok;
      }, false),
    setResolved: (nodeId: string, resolved: boolean): boolean =>
      withCanvas((c) => {
        const ok = canvasCall<boolean>(
          c,
          "set_comment_resolved",
          { node_id: nodeId, resolved, now_ms: Date.now() },
          false,
        );
        if (ok) onMutated();
        return ok;
      }, false),
    moveAnchor: (nodeId: string, screenX: number, screenY: number): boolean =>
      withCanvas((c) => {
        const ok = canvasCall<boolean>(
          c,
          "move_comment_anchor",
          { node_id: nodeId, screen_x: screenX, screen_y: screenY },
          false,
        );
        if (ok) onMutated();
        return ok;
      }, false),
    focusThread: (nodeId: string): boolean =>
      withCanvas((c) => {
        const vp = getViewport();
        const ok = canvasCall<boolean>(
          c,
          "focus_comment",
          { node_id: nodeId, viewport_w: vp.width, viewport_h: vp.height },
          false,
        );
        if (ok) onMutated();
        return ok;
      }, false),
  };
}

export type CommentActions = ReturnType<typeof createCommentActions>;
