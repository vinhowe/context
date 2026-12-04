import { showCanvasToast } from "./canvas-toast-state.ts";
import { canvasApiUrl } from "./host-config.ts";
import { getCanvasClientDelegates } from "./wasm/client-delegates.ts";

export interface ActiveAgentTurn {
  readonly boardId: string;
  readonly turnId: string;
  readonly opCount: number;
  readonly undoing: boolean;
}

type Listener = (active: ActiveAgentTurn | null) => void;

const AUTO_DISMISS_MS = 15_000;
const listeners = new Set<Listener>();
let current: ActiveAgentTurn | null = null;
let dismissTimer: ReturnType<typeof setTimeout> | null = null;

function emit(): void {
  for (const fn of listeners) fn(current);
}

function clearTimer(): void {
  if (dismissTimer !== null) {
    clearTimeout(dismissTimer);
    dismissTimer = null;
  }
}

function extractAgentTurnViaWasm(
  raw: string,
  wasmExtract: (input: string) => string,
): { turnId: string; opCount: number } | null {
  try {
    const res = JSON.parse(wasmExtract(raw)) as { turn_id: string; op_count: number } | null;
    return res ? { turnId: res.turn_id, opCount: res.op_count } : null;
  } catch {
    return null;
  }
}

function extractAgentTurnFallback(raw: string): { turnId: string; opCount: number } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const rec = parsed as Record<string, unknown>;
  if (rec.type !== "committed" && rec.type !== "text_update") return null;
  const turn = rec.agent_turn;
  if (typeof turn !== "string" || turn.trim().length === 0) return null;
  const opsLen = Array.isArray(rec.ops) ? Math.max(1, rec.ops.length) : 1;
  return { turnId: turn, opCount: opsLen };
}

/** Fast-path extractor for incoming `SyncServerMsg::Committed` / `TextUpdate` frames carrying an `agent_turn`. */
export function extractAgentTurnFromSyncMsg(raw: string): { turnId: string; opCount: number } | null {
  if (!raw.includes('"agent_turn"')) return null;
  const wasmExtract = getCanvasClientDelegates().extractAgentTurnJson;
  return wasmExtract ? extractAgentTurnViaWasm(raw, wasmExtract) : extractAgentTurnFallback(raw);
}

/** Subscribe to active undoable AI agent turn notifications; returns an unsubscribe callback. */
export function subscribeAgentTurn(listener: Listener): () => void {
  listeners.add(listener);
  listener(current);
  return () => listeners.delete(listener);
}

/** Record an incoming AI agent commit for 1-click undo, coalescing streamed ops sharing the same `turnId`. */
export function notifyAgentTurnCommitted(boardId: string, turnId: string, opCount = 1): void {
  clearTimer();
  const nextCount =
    current?.boardId === boardId && current.turnId === turnId
      ? current.opCount + Math.max(1, opCount)
      : Math.max(1, opCount);
  current = { boardId, turnId, opCount: nextCount, undoing: false };
  dismissTimer = setTimeout(() => {
    dismissTimer = null;
    current = null;
    emit();
  }, AUTO_DISMISS_MS);
  emit();
}

/** Dismiss the active agent-turn undo banner (also called on board switch / transport dispose). */
export function dismissAgentTurn(): void {
  clearTimer();
  if (current === null) return;
  current = null;
  emit();
}

/** Invoke the owner-only `POST /api/boards/{id}/undo-agent-turn` endpoint to atomically revert the active AI turn. */
export async function undoActiveAgentTurn(fetchFn: typeof fetch = fetch): Promise<boolean> {
  if (!current || current.undoing) return false;
  const target = current;
  current = { ...target, undoing: true };
  clearTimer();
  emit();
  try {
    const res = await fetchFn(canvasApiUrl(`/api/boards/${encodeURIComponent(target.boardId)}/undo-agent-turn`), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ agent_turn: target.turnId }),
    });
    if (!res.ok) {
      current = { ...target, undoing: false };
      emit();
      return false;
    }
    current = null;
    emit();
    showCanvasToast({ copy_id: "toast.agent_turn_undone", fallback: "Undid agent changes", tone: "neutral" });
    return true;
  } catch {
    current = { ...target, undoing: false };
    emit();
    return false;
  }
}
