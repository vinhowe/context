// Eagerly fetches and refreshes Canvas board summaries from `/canvas-proxy/api/boards`
// so Canvas boards are immediately available in workspace pickers before WebGPU mounts.
import type { CanvasBoardOption } from "./timeline/types";

function parseBoardItem(item: unknown): CanvasBoardOption | null {
  if (typeof item !== "object" || item === null) return null;
  const rec = item as Record<string, unknown>;
  if (rec.archived === true || typeof rec.id !== "string" || !rec.id) return null;
  const title = typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : rec.id;
  const rawUpdated = rec.updated_at_ms ?? rec.created_at_ms;
  const updatedAtMs = typeof rawUpdated === "number" && Number.isFinite(rawUpdated) ? rawUpdated : undefined;
  return updatedAtMs !== undefined ? { id: rec.id, title, updatedAtMs } : { id: rec.id, title };
}

function parseBoardsPayload(raw: unknown): CanvasBoardOption[] {
  if (typeof raw !== "object" || raw === null) return [];
  const list = (raw as { readonly boards?: unknown }).boards;
  if (!Array.isArray(list)) return [];
  const out: CanvasBoardOption[] = [];
  for (const item of list) {
    const parsed = parseBoardItem(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

export class CanvasBoardsStore {
  boards = $state<readonly CanvasBoardOption[]>([]);
  private loaded = false;

  async refresh(): Promise<void> {
    try {
      const res = await fetch("/canvas-proxy/api/boards", {
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return;
      this.boards = parseBoardsPayload((await res.json()) as unknown);
      this.loaded = true;
    } catch {
      // Canvas server may still be starting; keep last known list.
    }
  }

  ensureLoaded(): void {
    if (!this.loaded) void this.refresh();
  }

  async createBoard(title: string): Promise<CanvasBoardOption | null> {
    const trimmed = title.trim();
    if (!trimmed) return null;
    try {
      const res = await fetch("/canvas-proxy/api/boards", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ title: trimmed }),
      });
      if (!res.ok) return null;
      const raw = (await res.json()) as { readonly board?: Record<string, unknown> };
      const id = typeof raw.board?.id === "string" ? raw.board.id : null;
      if (!id) return null;
      const created: CanvasBoardOption = {
        id,
        title: typeof raw.board?.title === "string" && raw.board.title.trim() ? raw.board.title.trim() : trimmed,
        updatedAtMs: Date.now(),
      };
      this.boards = [created, ...this.boards.filter((b) => b.id !== id)];
      return created;
    } catch {
      return null;
    }
  }

  async renameBoard(boardId: string, title: string): Promise<boolean> {
    const trimmed = title.trim();
    if (!trimmed) return false;
    try {
      const res = await fetch(`/canvas-proxy/api/boards/${encodeURIComponent(boardId)}`, {
        method: "PATCH",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ title: trimmed }),
      });
      if (!res.ok) return false;
      this.boards = this.boards.map((b) => (b.id === boardId ? { ...b, title: trimmed, updatedAtMs: Date.now() } : b));
      return true;
    } catch {
      return false;
    }
  }
}
