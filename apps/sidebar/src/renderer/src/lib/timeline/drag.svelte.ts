// Pointer-event drag-and-drop controller for:
//   1. Tree placement within or across tasks (reorder depth-1 items, drop into/reorder inside split views,
//      pop split members back to depth 1, or drag a whole split group).
//   2. Dropping any sidebar item directly onto a Stage pane edge (left/right/top/bottom split) or center,
//      with a live ghost rect overlay.
//   3. Moving or Option-copying items between tasks and Unassigned.
// Uses window pointer events so dragging works from anywhere on a row.
import type {
  MoveSurfaceRequest,
  PlaceTaskItemRequest,
  StageDropRequest,
  StageDropZone,
  TaskDropPlacement,
  TaskLinkRef,
} from "./types";

export const UNASSIGNED_DROP_ID = "__unassigned__";
const DRAG_THRESHOLD_PX = 5;
const SPLIT_HEADER_EDGE_FRACTION = 0.25;
const EXPANDED_SPLIT_HEADER_TOP_FRACTION = 0.2;
const SPLIT_DEDENT_X_PX = 28;
const STAGE_HORIZONTAL_EDGE = 0.3;
const STAGE_VERTICAL_EDGE = 0.25;

export interface TaskDragBatchEntry {
  readonly surfaceKey: string;
  readonly item: TaskLinkRef;
  readonly fromTaskId: string | null;
}

export interface TaskDragPayload {
  readonly key: string;
  readonly surfaceKey: string;
  readonly item: TaskLinkRef;
  readonly fromTaskId: string | null;
  readonly label: string;
  readonly dragWholeGroup?: boolean;
  /** Non-empty when dragging a multi-selected group of rows together. */
  readonly batchItems?: readonly TaskDragBatchEntry[];
}

export interface TaskDragCallbacks {
  readonly onMove: (req: MoveSurfaceRequest) => void;
  readonly onMoveBatch?: (reqs: readonly MoveSurfaceRequest[]) => void;
  readonly onPlace?: (req: PlaceTaskItemRequest) => void;
  readonly onStageDrop?: (req: StageDropRequest) => void;
}

interface DropHit {
  readonly taskId: string | null;
  readonly label: string;
}

export type TreeDropRole = "single" | "split-header" | "split-member";

export interface TreeDropHit {
  readonly taskId: string;
  readonly targetKey: string;
  readonly role: TreeDropRole;
  readonly indicator: "before" | "after" | "into";
  readonly placement: TaskDropPlacement;
}

export interface StageDropHit {
  readonly paneId: string;
  readonly zone: StageDropZone;
  readonly ghostRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

/** Compute the stage drop zone & ghost rectangle for `(clientX, clientY)` inside `rect`. */
function resolveStageDropZone(
  clientX: number,
  clientY: number,
  rect: { readonly left: number; readonly top: number; readonly width: number; readonly height: number },
): {
  readonly zone: StageDropZone;
  readonly ghostRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
} {
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const relX = (clientX - rect.left) / w;
  const relY = (clientY - rect.top) / h;
  const halfW = Math.round(w / 2);
  const halfH = Math.round(h / 2);
  if (relX < STAGE_HORIZONTAL_EDGE) {
    return { zone: "left", ghostRect: { x: rect.left, y: rect.top, width: halfW, height: h } };
  }
  if (relX > 1 - STAGE_HORIZONTAL_EDGE) {
    return { zone: "right", ghostRect: { x: rect.left + w - halfW, y: rect.top, width: halfW, height: h } };
  }
  if (relY < STAGE_VERTICAL_EDGE) {
    return { zone: "top", ghostRect: { x: rect.left, y: rect.top, width: w, height: halfH } };
  }
  if (relY > 1 - STAGE_VERTICAL_EDGE) {
    return { zone: "bottom", ghostRect: { x: rect.left, y: rect.top + h - halfH, width: w, height: halfH } };
  }
  return { zone: "center", ghostRect: { x: rect.left, y: rect.top, width: w, height: h } };
}

function hitTestStagePane(clientX: number, clientY: number, payload: TaskDragPayload): StageDropHit | null {
  if (payload.dragWholeGroup) return null;
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    if (!(el instanceof HTMLElement)) continue;
    const paneId = el.dataset.workspacePane;
    if (!paneId) continue;
    const paneSurfaceKey = el.dataset.paneSurfaceKey;
    if (paneSurfaceKey && paneSurfaceKey === payload.surfaceKey) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const { zone, ghostRect } = resolveStageDropZone(clientX, clientY, r);
    return { paneId, zone, ghostRect };
  }
  return null;
}

function hitTestTreeRow(clientX: number, clientY: number, payload: TaskDragPayload): TreeDropHit | null {
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    if (!(el instanceof HTMLElement)) continue;
    const taskId = el.dataset.reorderTask;
    const targetKey = el.dataset.reorderKey;
    if (!taskId || !targetKey) continue;
    const role = el.dataset.reorderRole ?? "single";
    const groupKey = el.dataset.reorderGroup;
    const rect = el.getBoundingClientRect();
    const relY = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5;

    if (role === "split-header") {
      if (payload.dragWholeGroup && taskId === payload.fromTaskId && targetKey === payload.surfaceKey) return null;
      const expanded = el.dataset.reorderExpanded === "true";
      if (!payload.dragWholeGroup) {
        // Expanded split headers are immediately followed by their children, so never draw a
        // confusing "after" line between the header and its first child: top 20% = before group,
        // rest of the header = drop into split. Collapsed headers allow top/middle/bottom.
        const inIntoZone = expanded
          ? relY >= EXPANDED_SPLIT_HEADER_TOP_FRACTION
          : relY >= SPLIT_HEADER_EDGE_FRACTION && relY <= 1 - SPLIT_HEADER_EDGE_FRACTION;
        if (inIntoZone) {
          return {
            taskId,
            targetKey,
            role: "split-header",
            indicator: "into",
            placement: { kind: "into-split", groupKey: groupKey ?? targetKey },
          };
        }
      }
      const position: "before" | "after" =
        expanded && !payload.dragWholeGroup ? "before" : relY < 0.5 ? "before" : "after";
      return {
        taskId,
        targetKey,
        role: "split-header",
        indicator: position,
        placement: { kind: "root", targetKey, position },
      };
    }

    if (role === "split-member") {
      if (payload.dragWholeGroup) return null;
      if (taskId === payload.fromTaskId && targetKey === payload.surfaceKey) return null;
      const position: "before" | "after" = relY < 0.5 ? "before" : "after";
      const isLastMember = el.dataset.reorderLastMember === "true";
      // Pulling left past the depth-2 indent on the bottom half of the last split member
      // drops at task root right below the split (standard outliner dedent gesture).
      if (isLastMember && position === "after" && clientX - rect.left < SPLIT_DEDENT_X_PX) {
        return {
          taskId,
          targetKey,
          role: "split-member",
          indicator: "after",
          placement: { kind: "root", targetKey: groupKey ?? targetKey, position: "after" },
        };
      }
      return {
        taskId,
        targetKey,
        role: "split-member",
        indicator: position,
        placement: { kind: "into-split", groupKey: groupKey ?? targetKey, memberKey: targetKey, position },
      };
    }

    if (taskId === payload.fromTaskId && targetKey === payload.surfaceKey) return null;
    const position: "before" | "after" = relY < 0.5 ? "before" : "after";
    return {
      taskId,
      targetKey,
      role: "single",
      indicator: position,
      placement: { kind: "root", targetKey, position },
    };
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
  treeTarget = $state<TreeDropHit | null>(null);
  stageDrop = $state<StageDropHit | null>(null);

  private startX = 0;
  private startY = 0;
  private captureEl: HTMLElement | null = null;
  private capturePointerId: number | null = null;
  private callbacks: TaskDragCallbacks | null = null;
  private cleanupListeners: (() => void) | null = null;

  canDropOn(targetTaskId: string | null): boolean {
    return this.dragging && this.active !== null && this.active.fromTaskId !== targetTaskId;
  }

  isOver(targetTaskId: string | null): boolean {
    return this.dragging && this.overTaskId === targetTaskId;
  }

  reorderDepthFor(taskId: string, entryKey: string, role: TreeDropRole): 1 | 2 | undefined {
    if (!this.dragging || !this.treeTarget) return undefined;
    if (this.treeTarget.taskId !== taskId || this.treeTarget.targetKey !== entryKey || this.treeTarget.role !== role) {
      return undefined;
    }
    return this.treeTarget.placement.kind === "into-split" ? 2 : 1;
  }

  reorderLineFor(taskId: string, entryKey: string, role: TreeDropRole): "before" | "after" | "into" | null {
    if (!this.dragging || !this.treeTarget) return null;
    if (this.treeTarget.taskId !== taskId || this.treeTarget.targetKey !== entryKey || this.treeTarget.role !== role) {
      return null;
    }
    return this.treeTarget.indicator;
  }

  begin(event: PointerEvent, payload: TaskDragPayload, callbacks: TaskDragCallbacks): void {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("[data-row-action]")) return;
    this.clear();
    this.active = payload;
    this.callbacks = callbacks;
    this.captureEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.capturePointerId = event.pointerId;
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
      if (this.captureEl && this.capturePointerId !== null) {
        try {
          this.captureEl.setPointerCapture(this.capturePointerId);
        } catch {
          // Element detached or synthetic pointer event in tests.
        }
      }
    }
    this.x = event.clientX;
    this.y = event.clientY;
    this.copyMode = event.altKey;

    const stage = hitTestStagePane(event.clientX, event.clientY, payload);
    if (stage) {
      this.stageDrop = stage;
      this.treeTarget = null;
      this.overTaskId = undefined;
      this.overLabel = "";
      return;
    }
    this.stageDrop = null;

    const tree = hitTestTreeRow(event.clientX, event.clientY, payload);
    if (tree) {
      this.treeTarget = tree;
      this.overTaskId = undefined;
      this.overLabel = "";
      return;
    }
    this.treeTarget = null;

    const hit = hitTestDropWorkspace(event.clientX, event.clientY);
    if (hit && hit.taskId !== payload.fromTaskId && !payload.dragWholeGroup) {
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
    const stage = this.stageDrop;
    const tree = this.treeTarget;
    const targetTaskId = this.overTaskId;
    const copy = event.altKey;
    this.clear();
    if (!wasDragging) return;
    suppressNextClick();
    if (!payload || !callbacks) return;
    const batch = payload.batchItems;
    if (batch && batch.length > 1) {
      if (tree && callbacks.onMoveBatch) {
        callbacks.onMoveBatch(
          batch.map((entry) => ({
            item: entry.item,
            fromTaskId: entry.fromTaskId,
            toTaskId: tree.taskId,
            copy,
          })),
        );
        return;
      }
      if (targetTaskId !== undefined && callbacks.onMoveBatch) {
        callbacks.onMoveBatch(
          batch.map((entry) => ({
            item: entry.item,
            fromTaskId: entry.fromTaskId,
            toTaskId: targetTaskId,
            copy,
          })),
        );
        return;
      }
      return;
    }
    if (stage && callbacks.onStageDrop) {
      callbacks.onStageDrop({
        item: payload.item,
        fromTaskId: payload.fromTaskId,
        paneId: stage.paneId,
        zone: stage.zone,
      });
      return;
    }
    if (tree && callbacks.onPlace) {
      callbacks.onPlace({
        item: payload.item,
        dragKey: payload.surfaceKey,
        fromTaskId: payload.fromTaskId,
        toTaskId: tree.taskId,
        placement: tree.placement,
        copy,
        dragWholeGroup: payload.dragWholeGroup,
      });
      return;
    }
    if (targetTaskId === undefined || targetTaskId === payload.fromTaskId || payload.dragWholeGroup) return;
    callbacks.onMove({ item: payload.item, fromTaskId: payload.fromTaskId, toTaskId: targetTaskId, copy });
  }

  clear(): void {
    if (this.dragging) document.body.style.userSelect = "";
    if (this.captureEl && this.capturePointerId !== null) {
      try {
        if (this.captureEl.hasPointerCapture(this.capturePointerId)) {
          this.captureEl.releasePointerCapture(this.capturePointerId);
        }
      } catch {
        // Ignore capture release errors on detached nodes.
      }
    }
    this.captureEl = null;
    this.capturePointerId = null;
    this.cleanupListeners?.();
    this.cleanupListeners = null;
    this.active = null;
    this.callbacks = null;
    this.dragging = false;
    this.copyMode = false;
    this.overTaskId = undefined;
    this.overLabel = "";
    this.treeTarget = null;
    this.stageDrop = null;
  }

  destroy(): void {
    this.clear();
  }
}
