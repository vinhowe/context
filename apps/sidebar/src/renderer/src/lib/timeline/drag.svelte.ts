// Pointer-event drag-and-drop controller for reordering items within a task or moving/Option-copying
// them between tasks and Unassigned. Uses window pointer events so dragging works from anywhere on a row.
import type { MoveSurfaceRequest, ReorderTaskItemRequest, TaskLinkRef } from "./types";

export const UNASSIGNED_DROP_ID = "__unassigned__";
const DRAG_THRESHOLD_PX = 5;

export interface TaskDragPayload {
  readonly key: string;
  readonly surfaceKey: string;
  readonly item: TaskLinkRef;
  readonly fromTaskId: string | null;
  readonly label: string;
}

export interface TaskDragCallbacks {
  readonly onMove: (req: MoveSurfaceRequest) => void;
  readonly onReorder?: (req: ReorderTaskItemRequest) => void;
}

interface DropHit {
  readonly taskId: string | null;
  readonly label: string;
}

export interface ReorderHit {
  readonly taskId: string;
  readonly targetKey: string;
  readonly position: "before" | "after";
}

function hitTestReorder(clientX: number, clientY: number, fromTaskId: string | null): ReorderHit | null {
  if (!fromTaskId) return null;
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    if (!(el instanceof HTMLElement)) continue;
    const taskId = el.dataset.reorderTask;
    const targetKey = el.dataset.reorderKey;
    if (!taskId || !targetKey || taskId !== fromTaskId) continue;
    const rect = el.getBoundingClientRect();
    const position = clientY < rect.top + rect.height / 2 ? "before" : "after";
    return { taskId, targetKey, position };
  }
  return null;
}

function hitTestDropWorkspace(clientX: number, clientY: number): DropHit | null {
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    if (!(el instanceof HTMLElement)) continue;
    const raw = el.dataset.dropWorkspace;
    if (raw === undefined) continue;
    return {
      taskId: raw === UNASSIGNED_DROP_ID ? null : raw,
      label: el.dataset.dropLabel ?? "",
    };
  }
  return null;
}

function suppressNextClick(): void {
  const stop = (e: MouseEvent): void => {
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 0);
}

export class TaskDragController {
  active = $state<TaskDragPayload | null>(null);
  dragging = $state(false);
  x = $state(0);
  y = $state(0);
  copyMode = $state(false);
  overTaskId = $state<string | null | undefined>(undefined);
  overLabel = $state("");
  reorderTarget = $state<ReorderHit | null>(null);

  private startX = 0;
  private startY = 0;
  private callbacks: TaskDragCallbacks | null = null;
  private cleanupListeners: (() => void) | null = null;

  canDropOn(targetTaskId: string | null): boolean {
    return this.dragging && this.active !== null && this.active.fromTaskId !== targetTaskId;
  }

  isOver(targetTaskId: string | null): boolean {
    return this.dragging && this.overTaskId === targetTaskId;
  }

  reorderLineFor(taskId: string, entryKey: string): "before" | "after" | null {
    if (!this.dragging || !this.reorderTarget) return null;
    if (this.reorderTarget.taskId !== taskId || this.reorderTarget.targetKey !== entryKey) return null;
    return this.reorderTarget.position;
  }

  begin(event: PointerEvent, payload: TaskDragPayload, callbacks: TaskDragCallbacks): void {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("[data-row-action]")) return;
    this.clear();
    this.active = payload;
    this.callbacks = callbacks;
    this.startX = event.clientX;
    this.startY = event.clientY;
    this.x = event.clientX;
    this.y = event.clientY;
    this.copyMode = event.altKey;

    const onPointerMove = (e: PointerEvent): void => this.handleMove(e);
    const onPointerUp = (e: PointerEvent): void => this.handleUp(e);
    const onKeyChange = (e: KeyboardEvent): void => {
      if (e.key === "Escape") this.clear();
      else if (this.dragging) this.copyMode = e.altKey;
    };
    const onCancel = (): void => this.clear();

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
    window.addEventListener("keydown", onKeyChange);
    window.addEventListener("keyup", onKeyChange);

    this.cleanupListeners = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
      window.removeEventListener("keydown", onKeyChange);
      window.removeEventListener("keyup", onKeyChange);
    };
  }

  private handleMove(event: PointerEvent): void {
    const payload = this.active;
    if (!payload) return;
    if (!this.dragging) {
      if (Math.hypot(event.clientX - this.startX, event.clientY - this.startY) < DRAG_THRESHOLD_PX) return;
      this.dragging = true;
      document.body.style.userSelect = "none";
    }
    this.x = event.clientX;
    this.y = event.clientY;
    this.copyMode = event.altKey;

    const reorder = hitTestReorder(event.clientX, event.clientY, payload.fromTaskId);
    if (reorder && reorder.targetKey !== payload.surfaceKey) {
      this.reorderTarget = reorder;
      this.overTaskId = undefined;
      this.overLabel = "";
      return;
    }
    this.reorderTarget = null;

    const hit = hitTestDropWorkspace(event.clientX, event.clientY);
    if (hit && hit.taskId !== payload.fromTaskId) {
      this.overTaskId = hit.taskId;
      this.overLabel = hit.label;
    } else {
      this.overTaskId = undefined;
      this.overLabel = "";
    }
  }

  private handleUp(event: PointerEvent): void {
    const wasDragging = this.dragging;
    const payload = this.active;
    const callbacks = this.callbacks;
    const reorder = this.reorderTarget;
    const targetTaskId = this.overTaskId;
    const copy = event.altKey;
    this.clear();
    if (!wasDragging) return;
    suppressNextClick();
    if (!payload || !callbacks) return;
    if (reorder && callbacks.onReorder) {
      callbacks.onReorder({
        taskId: reorder.taskId,
        dragKey: payload.surfaceKey,
        targetKey: reorder.targetKey,
        position: reorder.position,
      });
      return;
    }
    if (targetTaskId === undefined || targetTaskId === payload.fromTaskId) return;
    callbacks.onMove({ item: payload.item, fromTaskId: payload.fromTaskId, toTaskId: targetTaskId, copy });
  }

  clear(): void {
    if (this.dragging) document.body.style.userSelect = "";
    this.cleanupListeners?.();
    this.cleanupListeners = null;
    this.active = null;
    this.callbacks = null;
    this.dragging = false;
    this.copyMode = false;
    this.overTaskId = undefined;
    this.overLabel = "";
    this.reorderTarget = null;
  }

  destroy(): void {
    this.clear();
  }
}
