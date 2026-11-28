import type { BoardSummary } from "./boards-api.ts";

/** Read `?board=<id>` from query string, defaulting to `"home"`. */
export function readBoardIdFromUrl(search?: string): string {
  const raw = search ?? (typeof window !== "undefined" ? window.location.search : "");
  const val = new URLSearchParams(raw).get("board")?.trim();
  if (!val) return "home";
  return val;
}

/** Update `?board=<id>` in browser history while preserving existing query parameters. */
export function writeBoardIdToUrl(boardId: string, replace = false): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!replace && url.searchParams.get("board") === boardId) return;
  url.searchParams.set("board", boardId);
  if (replace) window.history.replaceState(null, "", url);
  else window.history.pushState(null, "", url);
}

/** Listen for browser `popstate` events and emit the target `?board=` id. */
export function listenPopState(onBoardChange: (boardId: string) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const handler = (): void => onBoardChange(readBoardIdFromUrl(window.location.search));
  window.addEventListener("popstate", handler);
  return () => window.removeEventListener("popstate", handler);
}

/** Pick the first non-archived remaining board (excluding `deletedId`), or `null` if none remain. */
export function pickFallbackBoard(
  boards: readonly BoardSummary[],
  deletedId: string,
): { id: string; title: string } | null {
  const next = boards.find((b) => !b.archived && b.id !== deletedId);
  return next ? { id: next.id, title: next.title } : null;
}

/** Resolve a board title for HUD display with a clean fallback when metadata has not loaded. */
export function resolveBoardTitle(boards: readonly BoardSummary[], boardId: string): string {
  const fallback = boardId === "home" ? "Home" : boardId;
  return boards.find((b) => b.id === boardId)?.title ?? fallback;
}
