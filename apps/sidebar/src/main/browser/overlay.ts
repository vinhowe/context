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

interface PromptResults {
  auth: { username: string; password: string } | null;
  media: DisplayMediaPick | null;
  perm: { decision: BrowserPermissionDecision; remember: boolean };
}

type PromptKind = keyof PromptResults;

type PendingPrompt = {
  [K in PromptKind]: {
    readonly kind: K;
    readonly id: string;
    readonly resolve: (value: PromptResults[K]) => void;
    readonly cancel: () => void;
  };
}[PromptKind];

const DEFAULT_PERMISSION_ANCHOR: OverlayRect = { x: 256, y: 40, width: 28, height: 28 };

/** Coordinates browser overlay state and pending main-process prompts rendered inside the shellView. */
export class BrowserOverlayHost {
  private spec: BrowserOverlaySpec = { kind: "none" };
  private seq = 0;
  private pending: PendingPrompt | null = null;

  constructor(private readonly deps: OverlayHostDeps) {}

  state(): BrowserOverlaySpec {
    return this.spec;
  }

  openAnchored(kind: "downloads" | "site-info" | "extensions", anchor: OverlayRect): void {
    if (this.spec.kind === kind) return this.close();
    if (kind === "downloads") return this.show({ kind: "downloads", anchor }, true);
    if (kind === "extensions") return this.show({ kind: "extensions", anchor }, true);
    const info = this.deps.getSiteInfo();
    if (info) this.show({ kind: "site-info", anchor, info }, true);
  }

  openChromeImport(): void {
    if (this.spec.kind === "chrome-import") return;
    this.cancelPending();
    this.show({ kind: "chrome-import" }, true);
  }

  openHistory(): void {
    if (this.spec.kind === "history") return this.close();
    this.cancelPending();
    this.show({ kind: "history" }, true);
  }

  requestBasicAuth(host: string, realm: string): Promise<PromptResults["auth"]> {
    return this.requestPrompt("auth", null, (requestId) => ({ kind: "basic-auth", requestId, host, realm }));
  }

  requestDisplayMedia(items: readonly DisplayMediaItem[], desktopError: string): Promise<PromptResults["media"]> {
    return this.requestPrompt("media", null, (requestId) => ({
      kind: "display-media",
      requestId,
      items,
      desktopError,
    }));
  }

  requestPermission(
    prompt: Omit<BrowserPermissionPrompt, "requestId">,
    anchor: OverlayRect = DEFAULT_PERMISSION_ANCHOR,
  ): Promise<PromptResults["perm"]> {
    return this.requestPrompt("perm", { decision: "block", remember: false }, (requestId) => ({
      kind: "permission",
      anchor,
      prompt: { ...prompt, requestId },
    }));
  }

  handleAction(action: BrowserOverlayAction): void {
    switch (action.type) {
      case "dismiss":
        return this.close();
      case "basic-auth":
        return this.settle("auth", action.requestId, { username: action.username, password: action.password });
      case "basic-auth-cancel":
        return this.settle("auth", action.requestId, null);
      case "display-media":
        return this.settle("media", action.requestId, action.pick);
      case "permission-decide":
        return this.settle("perm", action.requestId, { decision: action.decision, remember: action.remember });
      case "permission-set":
      case "cert-revoke":
      case "download-action":
      case "clear-downloads":
        return this.handleSiteOrDownloadAction(action);
    }
  }

  close(): void {
    this.cancelPending();
    if (this.spec.kind !== "none") this.show({ kind: "none" }, false);
  }

  dispose(): void {
    this.cancelPending();
    this.spec = { kind: "none" };
  }

  private requestPrompt<K extends PromptKind>(
    kind: K,
    cancelValue: PromptResults[K],
    makeSpec: (requestId: string) => BrowserOverlaySpec,
  ): Promise<PromptResults[K]> {
    this.cancelPending();
    const id = `${kind}-${++this.seq}`;
    return new Promise<PromptResults[K]>((resolve) => {
      this.pending = { kind, id, resolve, cancel: () => resolve(cancelValue) } as PendingPrompt;
      this.show(makeSpec(id), true);
    });
  }

  private settle<K extends PromptKind>(kind: K, requestId: string, value: PromptResults[K]): void {
    const pending = this.pending;
    if (pending?.kind !== kind || pending.id !== requestId) return;
    this.pending = null;
    this.show({ kind: "none" }, false);
    (pending.resolve as (v: PromptResults[K]) => void)(value);
  }

  private handleSiteOrDownloadAction(
    action: Extract<
      BrowserOverlayAction,
      { type: "permission-set" | "cert-revoke" | "download-action" | "clear-downloads" }
    >,
  ): void {
    if (action.type === "download-action") return this.deps.onDownloadAction(action.id, action.action);
    if (action.type === "clear-downloads") return this.deps.onClearDownloads();
    if (action.type === "permission-set") {
      this.deps.onPermissionSet(action.origin, action.permission, action.decision);
    } else {
      this.deps.onCertRevoke(action.host);
    }
    if (this.spec.kind === "site-info") {
      const info = this.deps.getSiteInfo();
      if (info) this.show({ ...this.spec, info }, false);
    }
  }

  private show(next: BrowserOverlaySpec, focusHost: boolean): void {
    this.spec = next;
    this.deps.onStateChanged(this.spec, focusHost);
  }

  private cancelPending(): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    pending.cancel();
  }
}
