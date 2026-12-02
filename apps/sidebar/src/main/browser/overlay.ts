import { WebContentsView, type BrowserWindow } from "electron";
import type { BrowserDownloadSummary, BrowserOverlayPayload } from "../../shared/browser-ipc.js";
import {
  computeOverlayBounds,
  type BrowserOverlayAction,
  type BrowserOverlaySpec,
  type BrowserPermissionDecision,
  type BrowserPermissionKind,
  type BrowserPermissionPrompt,
  type BrowserSiteInfo,
  type DisplayMediaItem,
  type DisplayMediaPick,
  type OverlayRect,
} from "../../shared/browser-overlay.js";

export interface OverlayHostDeps {
  readonly pageUrl: string;
  readonly preload: string;
  readonly getDownloads: () => readonly BrowserDownloadSummary[];
  readonly getSiteInfo: () => BrowserSiteInfo | null;
  readonly onDownloadAction: (id: string, action: "pause" | "resume" | "cancel" | "open" | "reveal") => void;
  readonly onClearDownloads: () => void;
  readonly onPermissionSet: (
    origin: string,
    permission: BrowserPermissionKind,
    decision: BrowserPermissionDecision | "reset",
  ) => void;
  readonly onCertRevoke: (host: string) => void;
}

interface PendingBasicAuth {
  readonly id: string;
  readonly resolve: (creds: { username: string; password: string } | null) => void;
}

interface PendingDisplayMedia {
  readonly id: string;
  readonly resolve: (pick: DisplayMediaPick | null) => void;
}

interface PendingPermission {
  readonly id: string;
  readonly resolve: (res: { decision: BrowserPermissionDecision; remember: boolean }) => void;
}

const DEFAULT_PERMISSION_ANCHOR: OverlayRect = { x: 256, y: 40, width: 28, height: 28 };

/** Hosts all browser overlays in a single transparent WebContentsView stacked above active tabs. */
export class BrowserOverlayHost {
  private hostWindow: BrowserWindow | null = null;
  private view: WebContentsView | null = null;
  private attached = false;
  private ready = false;
  private spec: BrowserOverlaySpec = { kind: "none" };
  private seq = 0;
  private pendingAuth: PendingBasicAuth | null = null;
  private pendingMedia: PendingDisplayMedia | null = null;
  private pendingPermission: PendingPermission | null = null;

  constructor(private readonly deps: OverlayHostDeps) {}

  get currentSpec(): BrowserOverlaySpec {
    return this.spec;
  }

  attachHost(win: BrowserWindow): void {
    if (this.hostWindow === win) return;
    this.detach();
    this.hostWindow = win;
    this.ensureView();
    win.on("resize", () => this.syncBounds());
    win.on("closed", () => {
      if (this.hostWindow === win) {
        this.hostWindow = null;
        this.attached = false;
        this.cancelPending();
      }
    });
  }

  /** Re-assert z-order so the overlay view always sits above any newly mounted browser tab. */
  ensureTop(): void {
    if (this.spec.kind === "none" || !this.hostWindow || this.hostWindow.isDestroyed() || !this.view) return;
    if (this.attached) this.hostWindow.contentView.removeChildView(this.view);
    this.hostWindow.contentView.addChildView(this.view);
    this.attached = true;
    this.syncBounds();
  }

  payload(): BrowserOverlayPayload {
    return { spec: this.spec, downloads: this.deps.getDownloads() };
  }

  notifyDownloadsChanged(): void {
    if (this.spec.kind === "downloads") this.pushState();
  }

  openAnchored(kind: "downloads" | "site-info", anchor: OverlayRect): void {
    if (this.spec.kind === kind) {
      this.close();
      return;
    }
    if (kind === "downloads") {
      this.show({ kind: "downloads", anchor });
      return;
    }
    const info = this.deps.getSiteInfo();
    if (!info) return;
    this.show({ kind: "site-info", anchor, info });
  }

  requestBasicAuth(host: string, realm: string): Promise<{ username: string; password: string } | null> {
    this.cancelPending();
    const requestId = `auth-${++this.seq}`;
    return new Promise((resolve) => {
      this.pendingAuth = { id: requestId, resolve };
      this.show({ kind: "basic-auth", requestId, host, realm });
    });
  }

  requestDisplayMedia(items: readonly DisplayMediaItem[], desktopError: string): Promise<DisplayMediaPick | null> {
    this.cancelPending();
    const requestId = `media-${++this.seq}`;
    return new Promise((resolve) => {
      this.pendingMedia = { id: requestId, resolve };
      this.show({ kind: "display-media", requestId, items, desktopError });
    });
  }

  requestPermission(
    prompt: Omit<BrowserPermissionPrompt, "requestId">,
    anchor: OverlayRect = DEFAULT_PERMISSION_ANCHOR,
  ): Promise<{ decision: BrowserPermissionDecision; remember: boolean }> {
    this.cancelPending();
    const requestId = `perm-${++this.seq}`;
    return new Promise((resolve) => {
      this.pendingPermission = { id: requestId, resolve };
      this.show({ kind: "permission", anchor, prompt: { ...prompt, requestId } });
    });
  }

  handleAction(action: BrowserOverlayAction): void {
    if (action.type === "dismiss") {
      this.close();
      return;
    }
    if (action.type === "basic-auth" || action.type === "basic-auth-cancel") {
      this.resolveAuth(action);
      return;
    }
    if (action.type === "display-media") {
      this.resolveMedia(action.requestId, action.pick);
      return;
    }
    if (action.type === "permission-decide") {
      this.resolvePermission(action.requestId, action.decision, action.remember);
      return;
    }
    this.handleSiteOrDownloadAction(action);
  }

  close(): void {
    this.cancelPending();
    if (this.spec.kind === "none") return;
    this.spec = { kind: "none" };
    this.pushState();
    this.detach();
  }

  dispose(): void {
    this.cancelPending();
    this.detach();
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close();
    this.view = null;
    this.hostWindow = null;
  }

  private resolveAuth(action: Extract<BrowserOverlayAction, { type: "basic-auth" | "basic-auth-cancel" }>): void {
    const pending = this.pendingAuth;
    if (pending?.id !== action.requestId) return;
    this.pendingAuth = null;
    this.spec = { kind: "none" };
    this.pushState();
    this.detach();
    pending.resolve(action.type === "basic-auth" ? { username: action.username, password: action.password } : null);
  }

  private resolveMedia(requestId: string, pick: DisplayMediaPick | null): void {
    const pending = this.pendingMedia;
    if (pending?.id !== requestId) return;
    this.pendingMedia = null;
    this.spec = { kind: "none" };
    this.pushState();
    this.detach();
    pending.resolve(pick);
  }

  private resolvePermission(requestId: string, decision: BrowserPermissionDecision, remember: boolean): void {
    const pending = this.pendingPermission;
    if (pending?.id !== requestId) return;
    this.pendingPermission = null;
    this.spec = { kind: "none" };
    this.pushState();
    this.detach();
    pending.resolve({ decision, remember });
  }

  private handleSiteOrDownloadAction(
    action: Extract<
      BrowserOverlayAction,
      { type: "permission-set" | "cert-revoke" | "download-action" | "clear-downloads" }
    >,
  ): void {
    if (action.type === "download-action") {
      this.deps.onDownloadAction(action.id, action.action);
      return;
    }
    if (action.type === "clear-downloads") {
      this.deps.onClearDownloads();
      return;
    }
    if (action.type === "permission-set") {
      this.deps.onPermissionSet(action.origin, action.permission, action.decision);
    } else {
      this.deps.onCertRevoke(action.host);
    }
    if (this.spec.kind === "site-info") {
      const info = this.deps.getSiteInfo();
      if (info) {
        this.spec = { ...this.spec, info };
        this.pushState();
      }
    }
  }

  private show(next: BrowserOverlaySpec): void {
    this.ensureView();
    this.spec = next;
    this.ensureTop();
    this.pushState();
    if (this.view && !this.view.webContents.isDestroyed() && next.kind !== "permission") {
      this.view.webContents.focus();
    }
  }

  private ensureView(): void {
    if (this.view && !this.view.webContents.isDestroyed()) return;
    this.ready = false;
    const view = new WebContentsView({
      webPreferences: { preload: this.deps.preload, sandbox: false, contextIsolation: true },
    });
    view.setBackgroundColor("#00000000");
    view.webContents.once("did-finish-load", () => {
      this.ready = true;
      this.pushState();
    });
    void view.webContents.loadURL(`${this.deps.pageUrl}#browser-overlay`);
    this.view = view;
  }

  private syncBounds(): void {
    if (!this.attached || !this.view || !this.hostWindow || this.hostWindow.isDestroyed()) return;
    const bounds = computeOverlayBounds(this.spec, this.hostWindow.getContentBounds());
    if (!bounds) {
      this.detach();
      return;
    }
    this.view.setBounds(bounds);
  }

  private detach(): void {
    if (this.attached && this.view && this.hostWindow && !this.hostWindow.isDestroyed()) {
      this.hostWindow.contentView.removeChildView(this.view);
    }
    this.attached = false;
  }

  private pushState(): void {
    if (!this.ready || !this.view || this.view.webContents.isDestroyed()) return;
    this.view.webContents.send("browser:overlay-state", this.payload());
  }

  private cancelPending(): void {
    if (this.pendingAuth) {
      const p = this.pendingAuth;
      this.pendingAuth = null;
      p.resolve(null);
    }
    if (this.pendingMedia) {
      const p = this.pendingMedia;
      this.pendingMedia = null;
      p.resolve(null);
    }
    if (this.pendingPermission) {
      const p = this.pendingPermission;
      this.pendingPermission = null;
      p.resolve({ decision: "block", remember: false });
    }
  }
}
