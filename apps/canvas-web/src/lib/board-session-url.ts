import type { BoardSummary } from "./boards-api.ts";
import { getVirtualStressBoardTitle, isVirtualStressBoardId } from "./dev-stress-board.ts";
import { getCanvasHostConfig } from "./host-config.ts";
import { requireCanvasClientDelegates } from "./wasm/client-delegates.ts";

const LAST_BOARD_STORAGE_KEY = "canvas:last-board-id";

function readStoredBoardId(): string | null {
  try {
    const val = window.localStorage.getItem(LAST_BOARD_STORAGE_KEY)?.trim() ?? "";
    return val !== "" ? val : null;
  } catch {
    return null;
  }
}

function writeStoredBoardId(boardId: string): void {
  try {
    window.localStorage.setItem(LAST_BOARD_STORAGE_KEY, boardId);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

/** Read `?board=<id>` from query string (or stored board ID when embedded), defaulting to `"home"`. */
export function readBoardIdFromUrl(search?: string): string {
  const host = getCanvasHostConfig();
  if (!host.syncUrl && search === undefined) {
    return readStoredBoardId() ?? host.initialBoardId;
  }
  const raw = search ?? (typeof window !== "undefined" ? window.location.search : "");
  const val = new URLSearchParams(raw).get("board")?.trim();
  if (!val) return host.initialBoardId;
  return val;
}

/** Update `?board=<id>` in browser history (or localStorage when `syncUrl` is false). */
export function writeBoardIdToUrl(boardId: string, replace = false): void {
  if (typeof window === "undefined") return;
  if (!getCanvasHostConfig().syncUrl) {
    if (!isVirtualStressBoardId(boardId)) writeStoredBoardId(boardId);
    return;
  }
  const url = new URL(window.location.href);
  if (!replace && url.searchParams.get("board") === boardId) return;
  url.searchParams.set("board", boardId);
  if (replace) window.history.replaceState(null, "", url);
  else window.history.pushState(null, "", url);
}

/** Listen for browser `popstate` events and emit the target `?board=` id (no-op when `syncUrl` is false). */
export function listenPopState(onBoardChange: (boardId: string) => void): () => void {
  if (typeof window === "undefined" || !getCanvasHostConfig().syncUrl) return () => undefined;
  const handler = (): void => onBoardChange(readBoardIdFromUrl(window.location.search));
  window.addEventListener("popstate", handler);
  return () => window.removeEventListener("popstate", handler);
}

/** Pick the first non-archived remaining board (excluding `deletedId`) via canonical Rust `canvas-client`. */
export function pickFallbackBoard(
  boards: readonly BoardSummary[],
  deletedId: string,
): { id: string; title: string } | null {
  const found = JSON.parse(
    requireCanvasClientDelegates().pickFallbackBoardJson(JSON.stringify(boards), deletedId),
  ) as BoardSummary | null;
  return found ? { id: found.id, title: found.title } : null;
}

/** Resolve a board title for HUD display with a clean fallback when metadata has not loaded. */
export function resolveBoardTitle(boards: readonly BoardSummary[], boardId: string): string {
  const virtualTitle = getVirtualStressBoardTitle(boardId);
  if (virtualTitle) return virtualTitle;
  const fallback = boardId === "home" ? "Home" : boardId;
  return boards.find((b) => b.id === boardId)?.title ?? fallback;
}
