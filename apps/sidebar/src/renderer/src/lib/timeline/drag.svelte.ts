// Reactive HTML5 drag-and-drop controller for moving or Option-copying items between timeline tasks.
import type { MoveSurfaceRequest, TaskLinkRef } from "./types";

export interface TaskDragPayload {
  readonly item: TaskLinkRef;
  readonly fromTaskId: string | null;
  readonly label: string;
}

export class TaskDragController {
  active = $state<TaskDragPayload | null>(null);
  overKey = $state<string | null>(null);
  copyMode = $state(false);

  start(event: DragEvent, payload: TaskDragPayload): void {
    this.active = payload;
    this.overKey = null;
    this.copyMode = event.altKey;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "copyMove";
      event.dataTransfer.setData("text/plain", payload.label);
    }
  }

  canDropOn(targetTaskId: string | null): boolean {
    if (!this.active) return false;
    return this.active.fromTaskId !== targetTaskId;
  }

  dragOver(event: DragEvent, key: string, targetTaskId: string | null): void {
    if (!this.canDropOn(targetTaskId)) return;
    event.preventDefault();
    this.overKey = key;
    this.copyMode = event.altKey;
    if (event.dataTransfer) event.dataTransfer.dropEffect = event.altKey ? "copy" : "move";
  }

  dragLeave(event: DragEvent, key: string): void {
    const el = event.currentTarget as HTMLElement | null;
    const related = event.relatedTarget as Node | null;
    if (el && related && el.contains(related)) return;
    if (this.overKey === key) this.overKey = null;
  }

  drop(event: DragEvent, targetTaskId: string | null, onMove: (req: MoveSurfaceRequest) => void): void {
    if (!this.canDropOn(targetTaskId)) return;
    event.preventDefault();
    const payload = this.active;
    const copy = event.altKey;
    this.clear();
    if (!payload) return;
    onMove({ item: payload.item, fromTaskId: payload.fromTaskId, toTaskId: targetTaskId, copy });
  }

  clear(): void {
    this.active = null;
    this.overKey = null;
    this.copyMode = false;
  }
}
