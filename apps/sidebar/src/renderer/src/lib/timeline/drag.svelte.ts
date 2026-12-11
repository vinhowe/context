// Pointer-event drag-and-drop controller for moving or Option-copying items between timeline workspaces.
// Uses window pointer events (not HTML5 draggable) so dragging works cleanly from anywhere on a row,
// including over button text, icons, and favicons.
import type { MoveSurfaceRequest, TaskLinkRef } from "./types";

export const UNASSIGNED_DROP_ID = "__unassigned__";
const DRAG_THRESHOLD_PX = 5;

export interface TaskDragPayload {
  readonly key: string;
  readonly item: TaskLinkRef;
  readonly fromTaskId: string | null;
  readonly label: string;
}

interface DropHit {
  readonly taskId: string | null;
  readonly label: string;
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

  private startX = 0;
  private startY = 0;
  private onMove: ((req: MoveSurfaceRequest) => void) | null = null;
  private cleanupListeners: (() => void) | null = null;

  canDropOn(targetTaskId: string | null): boolean {
    return this.dragging && this.active !== null && this.active.fromTaskId !== targetTaskId;
  }

  isOver(targetTaskId: string | null): boolean {
    return this.dragging && this.overTaskId === targetTaskId;
  }

  begin(event: PointerEvent, payload: TaskDragPayload, onMove: (req: MoveSurfaceRequest) => void): void {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("[data-row-action]")) return;
    this.clear();
    this.active = payload;
    this.onMove = onMove;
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
    const onMove = this.onMove;
    const targetTaskId = this.overTaskId;
    const copy = event.altKey;
    this.clear();
    if (!wasDragging) return;
    suppressNextClick();
    if (!payload || !onMove || targetTaskId === undefined || targetTaskId === payload.fromTaskId) return;
    onMove({ item: payload.item, fromTaskId: payload.fromTaskId, toTaskId: targetTaskId, copy });
  }

  clear(): void {
    if (this.dragging) document.body.style.userSelect = "";
    this.cleanupListeners?.();
    this.cleanupListeners = null;
    this.active = null;
    this.onMove = null;
    this.dragging = false;
    this.copyMode = false;
    this.overTaskId = undefined;
    this.overLabel = "";
  }

  destroy(): void {
    this.clear();
  }
}
