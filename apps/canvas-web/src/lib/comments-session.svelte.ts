import {
  type CommentActions,
  type CommentFilterMode,
  type CommentOverlayView,
  type CommentPinCluster,
  type CommentThreadView,
  createCommentActions,
  type DraftCommentPin,
  EMPTY_COMMENT_OVERLAY,
  readVisibleCommentsOverlay,
} from "#lib/comments";
import type { CanvasBridge } from "#lib/wasm/bridge";

export interface CommentsHostDeps {
  getBridge: () => CanvasBridge | null;
  getViewport: () => { width: number; height: number };
  isReadOnly: () => boolean;
  onMutated: () => void;
  onSelectCommentTool: () => void;
  onReturnToSelectTool: () => void;
}

/** Reactive Svelte 5 controller for spatial comment pins, active thread popover, and drawer state. */
export class CommentsSessionController {
  overlay = $state<CommentOverlayView>(EMPTY_COMMENT_OVERLAY);
  drawerOpen = $state(false);
  filter = $state<CommentFilterMode>("open");
  activeThreadId = $state<string | null>(null);
  draftPin = $state<DraftCommentPin | null>(null);
  activeThread = $state<CommentThreadView | null>(null);
  threads = $state<CommentThreadView[]>([]);

  readonly actions: CommentActions;
  private readonly deps: CommentsHostDeps;
  private nextDraftId = 1;

  constructor(deps: CommentsHostDeps) {
    this.deps = deps;
    this.actions = createCommentActions(
      () => this.deps.getBridge()?.canvas ?? null,
      () => this.deps.getViewport(),
      () => {
        this.refreshAll();
        this.deps.onMutated();
      },
    );
  }

  get hasOpenComposerOrPopover(): boolean {
    return this.draftPin !== null || this.activeThreadId !== null;
  }

  get showResolvedPins(): boolean {
    return this.drawerOpen && (this.filter === "resolved" || this.filter === "all");
  }

  /** Fast per-frame / post-camera overlay projection (zero WASM calls when board has no comments). */
  refreshPins = (): void => {
    const bridge = this.deps.getBridge();
    if (!bridge) {
      this.overlay = EMPTY_COMMENT_OVERLAY;
      return;
    }
    const next = readVisibleCommentsOverlay(
      bridge.canvas,
      this.deps.getViewport(),
      this.showResolvedPins,
      this.activeThreadId,
    );
    this.overlay = next;
    if (this.activeThreadId) {
      this.activeThread = this.actions.readThread(this.activeThreadId);
      if (!this.activeThread) this.activeThreadId = null;
    }
    if (this.draftPin) {
      const projected = this.actions.projectAnchor(this.draftPin);
      if (
        projected &&
        (Math.abs(projected.screen_x - this.draftPin.screenX) > 0.25 ||
          Math.abs(projected.screen_y - this.draftPin.screenY) > 0.25 ||
          Math.abs(projected.world_x - this.draftPin.worldX) > 0.25 ||
          Math.abs(projected.world_y - this.draftPin.worldY) > 0.25)
      ) {
        this.draftPin = {
          ...this.draftPin,
          worldX: projected.world_x,
          worldY: projected.world_y,
          screenX: projected.screen_x,
          screenY: projected.screen_y,
        };
      }
    }
  };

  /** Full refresh of pins, active popover thread, and drawer list (when drawer is open). */
  refreshAll = (): void => {
    this.refreshPins();
    if (this.drawerOpen) {
      this.threads = this.actions.listThreads("all");
    }
  };

  reset = (): void => {
    this.overlay = EMPTY_COMMENT_OVERLAY;
    this.drawerOpen = false;
    this.filter = "open";
    this.activeThreadId = null;
    this.draftPin = null;
    this.activeThread = null;
    this.threads = [];
  };

  toggleDrawer = (open?: boolean): void => {
    const next = open ?? !this.drawerOpen;
    this.drawerOpen = next;
    if (next) {
      this.threads = this.actions.listThreads("all");
    }
    this.refreshPins();
  };

  setFilter = (next: CommentFilterMode): void => {
    this.filter = next;
    this.refreshPins();
  };

  openDraftAt = (screenX: number, screenY: number): void => {
    if (this.deps.isReadOnly()) return;
    const anchor = this.actions.previewAnchor(screenX, screenY);
    if (!anchor) return;
    this.activeThreadId = null;
    this.activeThread = null;
    this.draftPin = {
      id: this.nextDraftId++,
      worldX: anchor.world_x,
      worldY: anchor.world_y,
      screenX: anchor.screen_x,
      screenY: anchor.screen_y,
      anchoredNodeId: anchor.kind === "node" ? anchor.node_id : null,
      anchorU: anchor.kind === "node" ? anchor.u : undefined,
      anchorV: anchor.kind === "node" ? anchor.v : undefined,
    };
  };

  createFromDraft = (body: string): void => {
    const draft = this.draftPin;
    if (!draft || this.deps.isReadOnly()) return;
    const createdId = this.actions.createAtWorld(draft.worldX, draft.worldY, body);
    this.draftPin = null;
    if (createdId) {
      this.activeThreadId = createdId;
      this.activeThread = this.actions.readThread(createdId);
      this.refreshAll();
    }
  };

  openThread = (nodeId: string, focusCamera = false): void => {
    this.draftPin = null;
    if (focusCamera) {
      this.actions.focusThread(nodeId);
    }
    this.activeThreadId = nodeId;
    this.activeThread = this.actions.readThread(nodeId);
    this.refreshPins();
  };

  selectCluster = (cluster: CommentPinCluster): void => {
    const bridge = this.deps.getBridge();
    if (cluster.count > 1 && bridge) {
      const zoom = bridge.canvas.cameraZoom();
      if (zoom < 2.0) {
        bridge.canvas.zoom(cluster.screen_x, cluster.screen_y, 1.85);
        this.refreshPins();
        this.deps.onMutated();
        return;
      }
    }
    this.openThread(cluster.id, false);
  };

  closePopover = (): void => {
    this.draftPin = null;
    this.activeThreadId = null;
    this.activeThread = null;
    this.refreshPins();
  };

  handleEscape = (isCommentTool: boolean): boolean => {
    if (this.draftPin !== null || this.activeThreadId !== null) {
      this.closePopover();
      return true;
    }
    if (isCommentTool) {
      this.deps.onReturnToSelectTool();
      return true;
    }
    return false;
  };

  navigate = (direction: -1 | 1): void => {
    const list = this.actions.listThreads(this.filter === "resolved" ? "resolved" : "open");
    const pool = list.length > 0 ? list : this.actions.listThreads("all");
    if (pool.length <= 1) return;
    const idx = this.activeThreadId ? pool.findIndex((t) => t.node_id === this.activeThreadId) : -1;
    const nextIdx = idx < 0 ? 0 : (idx + direction + pool.length) % pool.length;
    const target = pool[nextIdx];
    if (target) this.openThread(target.node_id, true);
  };

  deleteThread = (nodeId: string): void => {
    if (this.actions.deleteThread(nodeId) && this.activeThreadId === nodeId) {
      this.activeThreadId = null;
      this.activeThread = null;
    }
  };

  enterCommentTool = (): void => {
    if (this.deps.isReadOnly()) return;
    this.deps.onSelectCommentTool();
  };
}
