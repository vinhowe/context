import type {
  BrowserOverlayAction,
  BrowserOverlaySpec,
  BrowserPermissionDecision,
  BrowserPermissionKind,
  BrowserPermissionPrompt,
  BrowserSiteInfo,
  DisplayMediaItem,
  DisplayMediaPick,
  OverlayRect,
} from "../../shared/browser-overlay.js";

export interface OverlayHostDeps {
  readonly getSiteInfo: () => BrowserSiteInfo | null;
  readonly onStateChanged: (spec: BrowserOverlaySpec, focusHost: boolean) => void;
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

/** Coordinates browser overlay state and pending main-process prompts rendered inside the shellView. */
export class BrowserOverlayHost {
  private spec: BrowserOverlaySpec = { kind: "none" };
  private seq = 0;
  private pendingAuth: PendingBasicAuth | null = null;
  private pendingMedia: PendingDisplayMedia | null = null;
  private pendingPermission: PendingPermission | null = null;

  constructor(private readonly deps: OverlayHostDeps) {}

  state(): BrowserOverlaySpec {
    return this.spec;
  }

  openAnchored(kind: "downloads" | "site-info", anchor: OverlayRect): void {
    if (this.spec.kind === kind) {
      this.close();
      return;
    }
    if (kind === "downloads") {
      this.show({ kind: "downloads", anchor }, true);
      return;
    }
    const info = this.deps.getSiteInfo();
    if (!info) return;
    this.show({ kind: "site-info", anchor, info }, true);
  }

  requestBasicAuth(host: string, realm: string): Promise<{ username: string; password: string } | null> {
    this.cancelPending();
    const requestId = `auth-${++this.seq}`;
    return new Promise((resolve) => {
      this.pendingAuth = { id: requestId, resolve };
      this.show({ kind: "basic-auth", requestId, host, realm }, true);
    });
  }

  requestDisplayMedia(items: readonly DisplayMediaItem[], desktopError: string): Promise<DisplayMediaPick | null> {
    this.cancelPending();
    const requestId = `media-${++this.seq}`;
    return new Promise((resolve) => {
      this.pendingMedia = { id: requestId, resolve };
      this.show({ kind: "display-media", requestId, items, desktopError }, true);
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
      this.show({ kind: "permission", anchor, prompt: { ...prompt, requestId } }, true);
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
    this.deps.onStateChanged(this.spec, false);
  }

  dispose(): void {
    this.cancelPending();
    this.spec = { kind: "none" };
  }

  private resolveAuth(action: Extract<BrowserOverlayAction, { type: "basic-auth" | "basic-auth-cancel" }>): void {
    const pending = this.pendingAuth;
    if (pending?.id !== action.requestId) return;
    this.pendingAuth = null;
    this.spec = { kind: "none" };
    this.deps.onStateChanged(this.spec, false);
    pending.resolve(action.type === "basic-auth" ? { username: action.username, password: action.password } : null);
  }

  private resolveMedia(requestId: string, pick: DisplayMediaPick | null): void {
    const pending = this.pendingMedia;
    if (pending?.id !== requestId) return;
    this.pendingMedia = null;
    this.spec = { kind: "none" };
    this.deps.onStateChanged(this.spec, false);
    pending.resolve(pick);
  }

  private resolvePermission(requestId: string, decision: BrowserPermissionDecision, remember: boolean): void {
    const pending = this.pendingPermission;
    if (pending?.id !== requestId) return;
    this.pendingPermission = null;
    this.spec = { kind: "none" };
    this.deps.onStateChanged(this.spec, false);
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
        this.deps.onStateChanged(this.spec, false);
      }
    }
  }

  private show(next: BrowserOverlaySpec, focusHost: boolean): void {
    this.spec = next;
    this.deps.onStateChanged(this.spec, focusHost);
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
